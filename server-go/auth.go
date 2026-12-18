package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"golang.org/x/crypto/pbkdf2"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	DefaultUser     = "admin"
	DefaultPassword = "888888"
	sessionCookie   = "bs_sid"
	sessionDays     = 30
	pbkdfIter       = 120000
	pbkdfLen        = 32
)

type User struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
}

/* ---------------- 密码 ---------------- */

func hashPassword(pwd string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key := pbkdf2.Key([]byte(pwd), salt, pbkdfIter, pbkdfLen, sha256.New)
	return fmt.Sprintf("pbkdf2$sha256$%d$%s$%s", pbkdfIter,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key)), nil
}

func verifyPassword(pwd, stored string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 5 || parts[0] != "pbkdf2" || parts[1] != "sha256" {
		return false
	}
	iter := 0
	if _, err := fmt.Sscanf(parts[2], "%d", &iter); err != nil || iter <= 0 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[3])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	got := pbkdf2.Key([]byte(pwd), salt, iter, len(want), sha256.New)
	return subtle.ConstantTimeCompare(got, want) == 1
}

/* ---------------- 会话 ---------------- */

func newToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (a *App) createSession(userID int64) (string, time.Time, error) {
	token := newToken()
	exp := time.Now().Add(sessionDays * 24 * time.Hour)
	_, err := a.DB.Exec("INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?,?,?,?)",
		token, userID, isoOf(exp), nowIso())
	return token, exp, err
}

func (a *App) sessionUser(r *http.Request) (*User, bool) {
	c, err := r.Cookie(sessionCookie)
	if err != nil || strings.TrimSpace(c.Value) == "" {
		return nil, false
	}
	var (
		uid int64
		exp string
	)
	err = a.DB.QueryRow("SELECT user_id, expires_at FROM sessions WHERE token = ?", c.Value).Scan(&uid, &exp)
	if err != nil {
		return nil, false
	}
	t, err := parseTime(exp)
	if err != nil || t.Before(time.Now()) {
		_, _ = a.DB.Exec("DELETE FROM sessions WHERE token = ?", c.Value)
		return nil, false
	}
	var name string
	if err := a.DB.QueryRow("SELECT username FROM users WHERE id = ?", uid).Scan(&name); err != nil {
		return nil, false
	}
	return &User{ID: uid, Username: name}, true
}

func setSessionCookie(w http.ResponseWriter, token string, exp time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    token,
		Path:     "/",
		Expires:  exp,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

func clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

/* ---------------- 登录限速（简单内存计数） ---------------- */

type limiter struct {
	mu     sync.Mutex
	hits   map[string][]time.Time
	window time.Duration
	max    int
}

func newLimiter(max int, window time.Duration) *limiter {
	return &limiter{hits: map[string][]time.Time{}, window: window, max: max}
}

func (l *limiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	list := l.hits[key]
	keep := list[:0]
	for _, t := range list {
		if now.Sub(t) < l.window {
			keep = append(keep, t)
		}
	}
	if len(keep) >= l.max {
		l.hits[key] = keep
		return false
	}
	l.hits[key] = append(keep, now)
	return true
}

var loginLimiter = newLimiter(8, time.Minute)

/* ---------------- 处理函数 ---------------- */

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "method", "只支持 POST")
		return
	}
	key := clientIP(r)
	if !loginLimiter.allow(key) {
		writeErr(w, http.StatusTooManyRequests, "too_many", "尝试次数太多，请等 1 分钟再试")
		return
	}
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "请求格式不对")
		return
	}
	username := strings.TrimSpace(body.Username)
	var (
		uid  int64
		hash string
	)
	err := a.DB.QueryRow("SELECT id, pass_hash FROM users WHERE username = ?", username).Scan(&uid, &hash)
	if err != nil || !verifyPassword(body.Password, hash) {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "账号或密码不对")
		return
	}
	token, exp, err := a.createSession(uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "登录失败，请重试")
		return
	}
	setSessionCookie(w, token, exp)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "user": User{ID: uid, Username: username}})
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
		_, _ = a.DB.Exec("DELETE FROM sessions WHERE token = ?", c.Value)
	}
	clearSessionCookie(w)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *App) handlePassword(w http.ResponseWriter, r *http.Request) {
	u, ok := a.sessionUser(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "请先登录")
		return
	}
	var body struct {
		Old string `json:"old"`
		New string `json:"new"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "请求格式不对")
		return
	}
	var hash string
	if err := a.DB.QueryRow("SELECT pass_hash FROM users WHERE id = ?", u.ID).Scan(&hash); err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "账号不存在")
		return
	}
	if !verifyPassword(body.Old, hash) {
		writeErr(w, http.StatusBadRequest, "invalid", "当前密码不对")
		return
	}
	if len(strings.TrimSpace(body.New)) < 6 {
		writeErr(w, http.StatusBadRequest, "invalid", "新密码至少 6 位")
		return
	}
	nh, err := hashPassword(body.New)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "保存失败")
		return
	}
	if _, err := a.DB.Exec("UPDATE users SET pass_hash = ? WHERE id = ?", nh, u.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "保存失败")
		return
	}
	// 改完密码，其它会话作废，本会话保留
	if c, err := r.Cookie(sessionCookie); err == nil {
		_, _ = a.DB.Exec("DELETE FROM sessions WHERE user_id = ? AND token != ?", u.ID, c.Value)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func clientIP(r *http.Request) string {
	if v := r.Header.Get("X-Forwarded-For"); v != "" {
		return strings.TrimSpace(strings.Split(v, ",")[0])
	}
	host := r.RemoteAddr
	if i := strings.LastIndex(host, ":"); i > 0 {
		host = host[:i]
	}
	return host
}

/* ---------------- 响应小工具 ---------------- */

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"error": code, "message": msg})
}
