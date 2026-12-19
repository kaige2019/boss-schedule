package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// 允许在网页里看的日志文件（白名单，防止越权读任意文件）
var logFiles = map[string]string{
	"server":   "server.log",
	"err":      "server.err.log",
	"launcher": "launcher.log",
	"panel":    "panel.log",
	"busy":     "port_busy.txt",
}

// handleLogFile 返回日志尾部若干行，供网页日志页轮询
func (a *App) handleLogFile(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		name = "server"
	}
	file, ok := logFiles[name]
	if !ok {
		writeErr(w, http.StatusBadRequest, "invalid", "没有这个日志")
		return
	}
	tail := 300
	if v, err := strconv.Atoi(r.URL.Query().Get("tail")); err == nil && v > 0 && v <= 3000 {
		tail = v
	}

	logDir := filepath.Join(filepath.Dir(a.DBFile), "logs")
	full := filepath.Join(logDir, file)

	info, statErr := os.Stat(full)
	if statErr != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"name": name, "file": file, "exists": false, "size": 0, "lines": 0, "text": "",
		})
		return
	}
	data, err := os.ReadFile(full)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", "读不了日志："+err.Error())
		return
	}
	text := string(data)
	if len(text) > 2 && text[0] == 0xEF && text[1] == 0xBB && text[2] == 0xBF {
		text = text[3:] // 去掉 UTF-8 BOM
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	if len(lines) > tail {
		lines = lines[len(lines)-tail:]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"name":     name,
		"file":     file,
		"exists":   true,
		"size":     info.Size(),
		"modified": info.ModTime().UTC().Format("2006-01-02T15:04:05.000Z"),
		"lines":    len(lines),
		"text":     strings.Join(lines, "\n"),
	})
}
