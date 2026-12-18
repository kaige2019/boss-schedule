package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	exitAlreadyRunning = 0
	exitPortBusy       = 2
	exitFailed         = 1
)

func envOr(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

// findRoot 从 exe 所在目录向上找 launcher.ps1，找不到就用 exe 目录
func findRoot() string {
	exe, err := os.Executable()
	dir := exe
	if err == nil {
		dir = filepath.Dir(exe)
	} else {
		dir, _ = os.Getwd()
	}
	cur := dir
	for i := 0; i < 6; i++ {
		if _, err := os.Stat(filepath.Join(cur, "launcher.ps1")); err == nil {
			return cur
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}
	return dir
}

func main() {
	port := 18888
	if v := envOr("APP_PORT", ""); v != "" {
		if n, err := atoiSafe(v); err == nil && n > 0 && n < 65536 {
			port = n
		}
	}
	root := findRoot()
	dbFile := envOr("DB_FILE", filepath.Join(root, "boss-schedule.db"))
	publicDir := envOr("PUBLIC_DIR", filepath.Join(root, "app", "public"))
	version := envOr("APP_VERSION", "0.0.0")
	logDir := filepath.Join(root, "logs")
	_ = os.MkdirAll(logDir, 0o755)

	busyFile := filepath.Join(logDir, "port_busy.txt")

	// Windows 上 0.0.0.0 有时能从别人手里"抢"一个已在监听的端口，
	// 所以绑定前先探一次：有人在听就别硬抢，直接判定 自己/他人
	if portInUse(port) {
		handleBusy(port, busyFile)
	}

	addr := fmt.Sprintf("0.0.0.0:%d", port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		handleBusy(port, busyFile)
	}
	_ = os.Remove(busyFile)

	db, err := OpenDB(dbFile)
	if err != nil {
		fmt.Fprintf(os.Stderr, "数据库打不开：%v\n", err)
		os.Exit(exitFailed)
	}
	defer db.Close()

	app := &App{DB: db, Port: port, Version: version, DBFile: dbFile, PublicDir: publicDir, StartedAt: time.Now()}
	if err := app.Bootstrap(); err != nil {
		fmt.Fprintf(os.Stderr, "初始化失败：%v\n", err)
		os.Exit(exitFailed)
	}

	fmt.Printf("[boss-schedule] listening on %d (go + sqlite) version=%s\n", port, version)
	srv := &http.Server{Handler: app.Routes(), ReadHeaderTimeout: 10 * time.Second}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintf(os.Stderr, "服务异常退出：%v\n", err)
		os.Exit(exitFailed)
	}
}

// portInUse 端口上是否已经有人在监听
func portInUse(port int) bool {
	c, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 800*time.Millisecond)
	if err != nil {
		return false
	}
	_ = c.Close()
	return true
}

// handleBusy 端口被占：是自己在跑就安静退出，是别人占用就写提示并退出码 2
func handleBusy(port int, busyFile string) {
	if isOurService(port) {
		fmt.Printf("ALREADY_RUNNING http://127.0.0.1:%d/\n", port)
		writePortBusy(busyFile, map[string]any{
			"ok":      true,
			"self":    true,
			"port":    port,
			"message": "服务已经在运行",
		})
		os.Exit(exitAlreadyRunning)
	}
	pid, name, path := portOwner(port)
	fmt.Fprintf(os.Stderr, "端口 %d 被占用：%s (PID %d)\n", port, name, pid)
	writePortBusy(busyFile, map[string]any{
		"ok":      false,
		"self":    false,
		"port":    port,
		"pid":     pid,
		"name":    name,
		"path":    path,
		"message": fmt.Sprintf("端口 %d 已被 %s 占用", port, orDash(name)),
		"time":    time.Now().Format(time.RFC3339),
	})
	os.Exit(exitPortBusy)
}

func orDash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "未知程序"
	}
	return s
}

func writePortBusy(path string, data map[string]any) {
	b, _ := json.MarshalIndent(data, "", "  ")
	_ = os.WriteFile(path, b, 0o644)
}

func atoiSafe(s string) (int, error) {
	n := 0
	if s == "" {
		return 0, errors.New("empty")
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, errors.New("bad")
		}
		n = n*10 + int(r-'0')
	}
	return n, nil
}

// isOurService 看端口上是不是本程序（health 能返回 ok）
func isOurService(port int) bool {
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/api/health", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	return resp.StatusCode == 200 && bytes.Contains(body, []byte(`"ok":true`))
}

var listenRe = regexp.MustCompile(`(?m)^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$`)

// portOwner 用 netstat + tasklist 查占用端口的进程
func portOwner(port int) (int, string, string) {
	out, err := exec.Command("netstat", "-ano", "-p", "TCP").Output()
	if err != nil {
		return 0, "", ""
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	pid := 0
	for sc.Scan() {
		line := sc.Text()
		if m := listenRe.FindStringSubmatch(line); m != nil {
			if p, err := atoiSafe(m[1]); err == nil && p == port {
				if v, err2 := atoiSafe(m[2]); err2 == nil {
					pid = v
					break
				}
			}
		}
	}
	if pid == 0 {
		return 0, "", ""
	}
	name, path := processInfo(pid)
	return pid, name, path
}

// processInfo 取进程名与可执行文件路径
func processInfo(pid int) (string, string) {
	ps := fmt.Sprintf(`Get-CimInstance Win32_Process -Filter "ProcessId=%d" | Select-Object -First 1 Name,ExecutablePath | ConvertTo-Json -Compress`, pid)
	out, err := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps).Output()
	if err != nil {
		return "", ""
	}
	var v struct {
		Name           string
		ExecutablePath string
	}
	if json.Unmarshal(bytes.TrimSpace(out), &v) != nil {
		return "", ""
	}
	return v.Name, v.ExecutablePath
}
