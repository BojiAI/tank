"""A stopped-writer deployment drill. All state and processes are synthetic."""
import contextlib
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import subprocess
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy"))
from host_release import Host, Service, database_path, digest, health_url


class Unit:
    def __init__(self, binary):
        self.binary = binary
        self.running = True
        self.fail_health = set()
        self.failure = None
        self.calls = []

    def active(self):
        return self.running

    def check_database(self, db):
        if db != self.db:
            raise RuntimeError("wrong database")

    def pid(self):
        return int(self.running)

    def control(self, action):
        self.calls.append(action)
        if action == "stop":
            self.running = False
        elif action == "start":
            self.running = True
        if self.failure == action:
            self.failure = None
            raise RuntimeError("injected " + action + " failure")

    def wait(self, exe, db, legacy=False):
        self.calls.append("legacy health" if legacy else "readiness")
        self.check_database(db)
        if not self.running or digest(self.binary) != digest(exe):
            raise RuntimeError("wrong running release")
        if exe.read_bytes() in self.fail_health:
            # Simulate a candidate that changed user data before failing a probe.
            with sqlite3.connect(db) as conn:
                conn.execute("INSERT INTO game VALUES('failed candidate')")
            (Path(str(db) + ".rounds") / "leqra" / "001.json").unlink(missing_ok=True)
            raise RuntimeError("candidate unhealthy")


class Drill(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.tmp = Path(self.scratch.name)
        exe, unit, env = [self.tmp / name for name in ("leqra-server", "leqra.service", "leqra.env")]
        exe.write_text("legacy")
        unit.write_text("custom old unit")
        env.write_text("LEQRA_CUSTOM=keep")
        self.svc = Unit(exe)
        self.svc.db = self.tmp / "data.sqlite"
        self.journal = Path(str(self.svc.db) + ".rounds") / "leqra"
        self.journal.mkdir(parents=True)
        (self.journal / "001.json").write_text("pending event")
        self.host = Host(self.tmp / "private", exe, unit, env, self.svc.db, self.svc, (os.getuid(), os.getgid()))
        self.stage = self.tmp / "upload"
        self.stage.mkdir()
        (self.stage / "commit").write_text("a" * 40)
        (self.stage / "leqra-server").write_text("first BOJI")
        (self.stage / "leqra.service").write_text("new unit")
        (self.stage / "leqra.env").write_text("defaults")
        with contextlib.closing(sqlite3.connect(self.svc.db)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("CREATE TABLE game (value TEXT)")
            conn.execute("INSERT INTO game VALUES ('original')")
            conn.commit()

    def run_action(self, action, arg=""):
        (self.stage / "action").write_text(action)
        (self.stage / "identifier").write_text(arg)
        with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink):
            self.host.run(self.stage)

    def records(self):
        with contextlib.closing(sqlite3.connect(self.svc.db)) as conn:
            return conn.execute("SELECT value FROM game ORDER BY rowid").fetchall()

    def test_deploy_rollback_and_rollforward(self):
        self.run_action("deploy")
        self.assertEqual("LEQRA_CUSTOM=keep", self.host.env.read_text())
        self.assertEqual("new unit", self.host.unit.read_text())
        self.assertIn("readiness", self.svc.calls)
        first = self.host.capture()
        self.run_action("rollback")
        self.assertTrue(self.svc.running)
        self.assertIn("legacy health", self.svc.calls)
        self.assertEqual("legacy", self.host.binary.read_text())
        self.assertEqual("custom old unit", self.host.unit.read_text())
        self.run_action("rollback", first)
        self.assertEqual("first BOJI", self.host.binary.read_text())
        self.assertEqual([("original",)], self.records())
        self.assertEqual(3, len(list(self.host.backups.glob("b-*"))))

    def test_failed_candidate_restores_binary_unit_data(self):
        self.svc.fail_health.add(b"first BOJI")
        with self.assertRaisesRegex(RuntimeError, "candidate unhealthy"):
            self.run_action("deploy")
        self.assertTrue(self.svc.running)
        self.assertEqual("legacy", self.host.binary.read_text())
        self.assertEqual("custom old unit", self.host.unit.read_text())
        self.assertEqual((self.journal / "001.json").read_text(), "pending event")
        self.assertEqual([("original",)], self.records())

    def test_stop_backup_install_and_start_failures_recover_service(self):
        for step in ("stop", "snapshot", "daemon-reload", "start"):
            with self.subTest(step=step):
                self.svc.failure = step
                with contextlib.ExitStack() as stack:
                    if step == "snapshot":
                        stack.enter_context(patch.object(self.host, "snapshot", side_effect=OSError("disk full")))
                    with self.assertRaises((RuntimeError, OSError)):
                        self.run_action("deploy")
                self.assertTrue(self.svc.running)
                self.assertEqual("legacy", self.host.binary.read_text())
                self.assertEqual([("original",)], self.records())

    def test_restore_from_off_host_copy_and_reject_damaged_copy(self):
        self.run_action("backup")
        backup = next(self.host.backups.glob("b-*"))
        incoming = self.stage / "import"
        shutil.copytree(backup, incoming)
        with sqlite3.connect(self.svc.db) as conn:
            conn.execute("INSERT INTO game VALUES('later')")
        saved = (incoming / "data.sqlite").read_bytes()
        (incoming / "data.sqlite").write_bytes(b"broken")
        self.svc.calls.clear()
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.run_action("restore")
        self.assertNotIn("stop", self.svc.calls)
        self.assertEqual(2, len(self.records()))
        (incoming / "data.sqlite").write_bytes(saved)
        (self.journal / "002.json").write_text("newer event")
        self.run_action("restore")
        self.assertFalse((self.journal / "002.json").exists())
        self.assertTrue(self.svc.running)
        self.assertEqual([("original",)], self.records())
        self.assertEqual(self.svc.db.stat().st_mode & 0o777, 0o600)
        newer = next(path for path in self.host.backups.glob("b-*") if path != backup)
        shutil.rmtree(incoming)
        self.run_action("restore", newer.name)
        self.assertEqual((self.journal / "002.json").read_text(), "newer event")
        self.assertEqual([("original",), ("later",)], self.records())

    def test_inactive_backup_stays_inactive_and_bad_paths_are_rejected(self):
        self.svc.running = False
        self.run_action("backup")
        self.assertFalse(self.svc.running)
        with self.assertRaises(ValueError):
            self.run_action("rollback", "../../escape")
        for url in ("https://example.com", "http://192.0.2.1:80", "http://127.0.0.1/redirect"):
            with self.assertRaises(ValueError):
                Service(url)

    def test_backup_contains_a_real_uncheckpointed_sqlite_wal(self):
        # Simulate the writer exiting after a durable commit with live WAL pages.
        code = """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute('PRAGMA journal_mode=WAL')
db.execute('PRAGMA locking_mode=EXCLUSIVE')
db.execute("INSERT INTO game VALUES ('committed only in WAL')")
db.commit()
os._exit(0)
"""
        subprocess.run([sys.executable, "-c", code, str(self.svc.db)], check=True)
        self.assertTrue(Path(str(self.svc.db) + "-wal").is_file())
        self.run_action("backup")
        folder = next(self.host.backups.glob("b-*"))
        with contextlib.closing(sqlite3.connect(folder / "data.sqlite")) as conn:
            rows = conn.execute("SELECT value FROM game ORDER BY rowid").fetchall()
            self.assertEqual([("original",), ("committed only in WAL",)], rows)
        self.assertFalse((folder / "data.sqlite-wal").exists())

    def test_corrupt_journal_import_fails_before_stopping(self):
        self.run_action("backup")
        folder = next(self.host.backups.glob("b-*"))
        (folder / "rounds" / "leqra" / "001.json").write_text("wrong receipt")
        self.svc.calls.clear()
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.run_action("restore", folder.name)
        self.assertEqual([], self.svc.calls)
        self.assertTrue(self.svc.running)

    def test_first_install_failure_leaves_host_configuration_and_database(self):
        self.svc.running = False
        self.host.binary.unlink()
        self.host.unit.unlink()
        self.svc.fail_health.add(b"first BOJI")
        with self.assertRaisesRegex(RuntimeError, "candidate unhealthy"):
            self.run_action("deploy")
        self.assertFalse(self.svc.running)
        self.assertFalse(self.host.binary.exists())
        self.assertFalse(self.host.unit.exists())
        self.assertEqual(self.host.env.read_text(), "LEQRA_CUSTOM=keep")
        self.assertEqual([("original",)], self.records())

    def test_corrupt_archived_release_is_rejected_before_downtime(self):
        self.run_action("deploy")
        prior = next(folder for folder in self.host.releases.iterdir() if (folder / "health").read_text() == "legacy")
        (prior / "binary").write_text("damaged")
        self.svc.calls.clear()
        with self.assertRaisesRegex(ValueError, "release checksum"):
            self.run_action("rollback", prior.name)
        self.assertEqual(self.svc.calls, [])
        self.assertTrue(self.svc.running)

    def test_broken_recovery_keeps_service_stopped(self):
        self.svc.fail_health.add(b"first BOJI")
        with patch.object(self.host, "restore", side_effect=OSError("recovery disk full")):
            with self.assertRaisesRegex(RuntimeError, "Service stopped"):
                self.run_action("deploy")
        self.assertFalse(self.svc.running)
        self.assertEqual(self.host.binary.read_text(), "first BOJI")
        self.assertEqual(self.svc.calls.count("start"), 1)

    def test_writer_cannot_stop_blocks_rollback_and_requests_isolation(self):
        self.svc.fail_health.add(b"first BOJI")
        original = self.svc.control
        def faulty_stop(action):
            if action == "stop" and self.host.binary.read_text() == "first BOJI":
                raise RuntimeError("writer would not stop")
            original(action)
        with patch.object(self.svc, "control", side_effect=faulty_stop):
            with self.assertRaisesRegex(RuntimeError, "cannot confirm shutdown"):
                self.run_action("deploy")
        self.assertEqual(self.host.binary.read_text(), "first BOJI")
        self.assertEqual(self.svc.calls.count("start"), 1)

    def test_data_path_detects_new_legacy_and_overridden_active_config(self):
        missing = self.tmp / "missing"
        with patch.object(self.svc, "active_database", create=True, return_value=self.svc.db):
            self.assertEqual(database_path("", self.svc, missing, missing), self.svc.db)
        self.svc.running = False
        self.assertEqual(database_path("", self.svc, missing, missing), Path("/var/lib/leqra/data.sqlite"))
        self.assertEqual(database_path("", self.svc, missing, self.host.binary), Path("/opt/leqra/data.sqlite"))
        self.host.env.write_text("LEQRA_DATA=/mnt/app/data.sqlite\n")
        self.assertEqual(database_path("", self.svc, self.host.env, missing), Path("/mnt/app/data.sqlite"))
        self.assertEqual(database_path("/x/alt", self.svc, self.host.env, missing), Path("/x/alt"))

    def test_health_infers_fresh_legacy_and_running_ports(self):
        self.svc.running = False
        self.assertEqual(health_url(self.svc, self.tmp / "missing"), "http://127.0.0.1:8080")
        self.host.env.write_text("PORT=80\n")
        self.assertEqual(health_url(self.svc, self.host.env), "http://127.0.0.1:80")
        self.host.env.write_text("PORT=80\nADDR=127.0.0.1:8080\n")
        self.assertEqual(health_url(self.svc, self.host.env), "http://127.0.0.1:8080")
        self.svc.running = True
        with patch.object(self.svc, "process_settings", create=True, return_value=(self.tmp, {"ADDR": "[::]:8182"})):
            self.assertEqual(health_url(self.svc, self.host.env), "http://[::1]:8182")

    def test_preexisting_host_configuration_and_wrong_db(self):
        self.host.database = self.tmp / "wrong db"
        with self.assertRaisesRegex(RuntimeError, "wrong database"):
            self.run_action("deploy")
        self.assertNotIn("stop", self.svc.calls)
        self.assertEqual("LEQRA_CUSTOM=keep", self.host.env.read_text())


if __name__ == "__main__":
    unittest.main()
