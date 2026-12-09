package main

import (
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"net/smtp"
	"os"
	"strconv"
	"strings"
	"time"
)

// A loopback relay can deliver locally. Across the network require authenticated
// TLS before transmitting a code or SMTP password.
func smtpCodeSender() codeSender {
	addr := os.Getenv("LEQRA_SMTP_ADDR")
	from := os.Getenv("LEQRA_SMTP_FROM")
	if addr == "" || from == "" {
		return nil
	}
	user, password := os.Getenv("LEQRA_SMTP_USER"), os.Getenv("LEQRA_SMTP_PASSWORD")
	sender, err := mail.ParseAddress(from)
	if err != nil || strings.ContainsAny(from, "\r\n") || (user == "") != (password == "") {
		return nil
	}
	host, port, err := net.SplitHostPort(addr)
	number, portErr := strconv.ParseUint(port, 10, 16)
	if err != nil || host == "" || portErr != nil || number == 0 {
		return nil
	}
	return func(email, code string, deletion bool) error {
		conn, err := net.DialTimeout("tcp", addr, 4*time.Second)
		if err != nil {
			return err
		}
		defer conn.Close()
		if err = conn.SetDeadline(time.Now().Add(8 * time.Second)); err != nil {
			return err
		}
		client, err := smtp.NewClient(conn, host)
		if err != nil {
			return err
		}
		defer client.Close()
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err = client.StartTLS(&tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}); err != nil {
				return err
			}
		} else if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return errors.New("SMTP relay requires STARTTLS")
		}
		if user != "" {
			if err = client.Auth(smtp.PlainAuth("", user, password, host)); err != nil {
				return err
			}
		}
		if err = client.Mail(sender.Address); err != nil {
			return err
		}
		if err = client.Rcpt(email); err != nil {
			return err
		}
		w, err := client.Data()
		if err != nil {
			return err
		}
		subject, message := "BOJI sign-in code", "Your BOJI sign-in code is "+code+". It expires in 10 minutes."
		if deletion {
			subject, message = "Confirm BOJI account deletion", "Your code for permanently deleting your BOJI account is "+code+". It expires in 10 minutes. If you did not request deletion, ignore this email."
		}
		_, err = fmt.Fprintf(w, "From: %s\r\nTo: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s\r\n", sender.String(), email, subject, message)
		if err != nil {
			return err
		}
		if err = w.Close(); err != nil {
			return err
		}
		// A successful DATA reply acknowledges delivery. A lost QUIT reply
		// must not invalidate the code already accepted by the relay.
		_ = client.Quit()
		return nil
	}
}
