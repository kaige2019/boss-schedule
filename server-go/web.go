package main

import (
	"context"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

type ctxKey int

const userKey ctxKey = iota

func withUser(ctx context.Context, u *User) context.Context {
	return context.WithValue(ctx, userKey, u)
}

func userFrom(r *http.Request) *User {
	if v, ok := r.Context().Value(userKey).(*User); ok && v != nil {
		return v
	}
	return &User{Username: ""}
}

// handleStatic 静态页面：未登录一律跳登录页；登录后正常访问，未知路径回首页
func (a *App) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeErr(w, http.StatusMethodNotAllowed, "method", "只支持 GET")
		return
	}
	clean := path.Clean("/" + strings.TrimPrefix(r.URL.Path, "/"))

	// 登录页与静态资源不需要登录
	anonymous := clean == "/login.html" ||
		strings.HasPrefix(clean, "/assets/") ||
		clean == "/favicon.ico"

	_, logged := a.sessionUser(r)
	if !logged && !anonymous {
		if strings.HasPrefix(clean, "/api/") {
			writeErr(w, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		http.Redirect(w, r, "/login.html", http.StatusFound)
		return
	}
	if clean == "/" && logged {
		a.serveFile(w, r, "index.html")
		return
	}

	rel := strings.TrimPrefix(clean, "/")
	if rel == "" {
		rel = "index.html"
	}
	full := filepath.Join(a.PublicDir, filepath.FromSlash(rel))
	if info, err := os.Stat(full); err == nil && !info.IsDir() {
		a.serveFile(w, r, rel)
		return
	}
	// 前端路由兜底
	a.serveFile(w, r, "index.html")
}

func (a *App) serveFile(w http.ResponseWriter, r *http.Request, rel string) {
	full := filepath.Join(a.PublicDir, filepath.FromSlash(rel))
	f, err := os.Open(full)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	// 静态资源允许缓存 1 小时，HTML 不缓存，改完立即可见
	if strings.HasSuffix(rel, ".html") {
		w.Header().Set("Cache-Control", "no-store, must-revalidate")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}
	http.ServeContent(w, r, rel, info.ModTime(), f)
}
