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
var registerLimiter = newLimiter(5, 10*time.Minute)

// uaShort 把 User-Agent 压成一个短标签，写进日志用
func uaShort(r *http.Request) string {
	ua := strings.ToLower(r.Header.Get("User-Agent"))
	switch {
	case strings.Contains(ua, "micromessenger"):
		return "微信"
	case strings.Contains(ua, "edg/"):
		return "Edge"
	case strings.Contains(ua, "chrome/") && strings.Contains(ua, "mobile"):
		return "手机 Chrome"
	case strings.Contains(ua, "chrome/"):
		return "Chrome"
	case strings.Contains(ua, "safari/"):
		return "Safari"
	case strings.Contains(ua, "firefox/"):
		return "Firefox"
	case strings.Contains(ua, "curl/"):
		return "命令行"
	case ua == "":
		return "未知设备"
	default:
		return "其他设备"
	}
}

func (a *App) logAuth(action, actor, title, detail string) {
	a.logOp(nil, action, actor, title, detail)
}

/* ---------------- 处理函数 ---------------- */

// handleRegister 开放注册：注册完直接登录，之后就能给老板排日程
func (a *App) handleRegister(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if !registerLimiter.allow(ip) {
		writeErr(w, http.StatusTooManyRequests, "too_many", "注册太频繁，请等一会儿再试")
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
	if n := utf8Len(username); n < 2 || n > 20 {
		writeErr(w, http.StatusBadRequest, "invalid", "账号 2–20 位")
		return
	}
	for _, c := range username {
		if c == ' ' || c == '\t' || c == '/' || c == '\\' || c == '"' || c == '\'' {
			writeErr(w, http.StatusBadRequest, "invalid", "账号不能带空格和特殊符号")
			return
		}
	}
	if utf8Len(body.Password) < 6 {
		writeErr(w, http.StatusBadRequest, "invalid", "密码至少 6 位")
		return
	}
	hash, err := hashPassword(body.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "注册失败，请重试")
		return
	}
	res, err := a.DB.Exec("INSERT INTO users (username, pass_hash, created_at) VALUES (?,?,?)",
		username, hash, nowIso())
	if err != nil {
		writeErr(w, http.StatusConflict, "exists", "这个账号已经有人用了")
		return
	}
	uid, _ := res.LastInsertId()

	token, exp, err := a.createSession(uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "注册成功但登录失败，请直接登录")
		return
	}
	setSessionCookie(w, token, exp)
	a.logAuth("register", username, "注册账号", fmt.Sprintf("%s · %s", ip, uaShort(r)))
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "user": User{ID: uid, Username: username}})
}

func utf8Len(s string) int { return len([]rune(s)) }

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
		a.logAuth("login_fail", orDash(username), "登录失败", fmt.Sprintf("%s · %s", key, uaShort(r)))
		writeErr(w, http.StatusUnauthorized, "unauthorized", "账号或密码不对")
		return
	}
	token, exp, err := a.createSession(uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "登录失败，请重试")
		return
	}
	setSessionCookie(w, token, exp)
	a.logAuth("login", username, "登录", fmt.Sprintf("%s · %s", key, uaShort(r)))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "user": User{ID: uid, Username: username}})
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	if u, ok := a.sessionUser(r); ok {
		a.logAuth("logout", u.Username, "退出登录", fmt.Sprintf("%s · %s", clientIP(r), uaShort(r)))
	}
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
	a.logAuth("password", u.Username, "修改密码", fmt.Sprintf("%s · %s", clientIP(r), uaShort(r)))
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
