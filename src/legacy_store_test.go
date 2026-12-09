package main

import "net/http"

// Fixtures for the archived callsign storage format. The application no longer
// serves these handlers or opens a second database for the Infinity arena.
func legacyAccountHandler(a *App) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/account", a.onlineAccount)
	mux.HandleFunc("/api/account/", a.onlineAccount)
	mux.HandleFunc("/api/callsigns", a.callsignAvailability)
	mux.HandleFunc("/api/callsigns/generate", a.generateCallsigns)
	return mux
}
func (s *infiniteServer) openPublicStore(path string) error {
	if path == "" {
		return nil
	}
	db, err := openAppDatabase(path)
	if err != nil {
		return err
	}
	if err = s.loadPublicStore(db); err != nil {
		db.Close()
		return err
	}
	s.closePublicDB = db.Close
	return nil
}

func newHub(maxRooms int) *Hub {
	h := newRoomHub(maxRooms)
	h.legacyAdmission = true
	h.matchmakingEnabled = true // Keep exercising the paused queue protocols in their fixtures.
	return h
}

func newApp(maxRooms int, origins []string) *App {
	return applicationWithHub(newHub(maxRooms), origins)
}
