package main

// 老板日程 安装程序：把内嵌的安装包解压到目标目录，建快捷方式，起服务，打开网页。
// 用法：
//   老板日程-安装程序.exe                        装到 %LOCALAPPDATA%\老板日程，装完自动启动
//   老板日程-安装程序.exe --dir "D:\老板日程"    指定目录
//   --silent     不弹任何框（失败时只写日志）
//   --no-start   只安装，不启动服务、不开网页

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

//go:embed pkg.zip
var pkgZip []byte

const appName = "老板日程"
const appVer = "1.13.2"

var (
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	user32   = syscall.NewLazyDLL("user32.dll")
	procMBW  = user32.NewProc("MessageBoxW")
	procFree = kernel32.NewProc("FreeConsole")
)

func msgBox(title, text string, flags uintptr) {
	t, _ := syscall.UTF16PtrFromString(title)
	m, _ := syscall.UTF16PtrFromString(text)
	procMBW.Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), flags)
}

type installer struct {
	dir    string
	silent bool
	start  bool
	logF   *os.File
}

func (in *installer) logf(format string, a ...any) {
	if in.logF != nil {
		fmt.Fprintf(in.logF, "[%s] %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(format, a...))
	}
}

func hiddenCmd(name string, args ...string) *exec.Cmd {
	c := exec.Command(name, args...)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return c
}

func (in *installer) extract() (int, error) {
	zr, err := zip.NewReader(bytes.NewReader(pkgZip), int64(len(pkgZip)))
	if err != nil {
		return 0, err
	}
	n := 0
	for _, f := range zr.File {
		name := strings.ReplaceAll(f.Name, "\\", "/")
		name = strings.TrimPrefix(name, "/")
		if name == "" || strings.Contains(name, "..") {
			continue
		}
		dest := filepath.Join(in.dir, filepath.FromSlash(name))
		if strings.HasSuffix(name, "/") {
			if err := os.MkdirAll(dest, 0o755); err != nil {
				return n, err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return n, err
		}
		rc, err := f.Open()
		if err != nil {
			return n, err
		}
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
		if err != nil {
			rc.Close()
			return n, fmt.Errorf("%s: %w", name, err)
		}
		_, err = io.Copy(out, rc)
		out.Close()
		rc.Close()
		if err != nil {
			return n, fmt.Errorf("%s: %w", name, err)
		}
		n++
	}
	return n, nil
}

func (in *installer) shortcut(dir, name, target, workDir string) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	lnk := filepath.Join(dir, name+".lnk")
	ps := fmt.Sprintf(`$w=New-Object -ComObject WScript.Shell;$s=$w.CreateShortcut('%s');$s.TargetPath='%s';$s.WorkingDirectory='%s';$s.IconLocation='%s';$s.Description='%s';$s.Save()`,
		strings.ReplaceAll(lnk, "'", "''"),
		strings.ReplaceAll(target, "'", "''"),
		strings.ReplaceAll(workDir, "'", "''"),
		strings.ReplaceAll(target, "'", "''"),
		appName)
	c := hiddenCmd("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps)
	_ = c.Run()
	in.logf("shortcut %s -> %s", lnk, target)
}

func (in *installer) runLauncher(action string) int {
	launcher := filepath.Join(in.dir, "launcher.ps1")
	if _, err := os.Stat(launcher); err != nil {
		return -1
	}
	c := hiddenCmd("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", launcher, "-Action", action)
	if err := c.Run(); err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			return ee.ExitCode()
		}
		return -1
	}
	return 0
}

func main() {
	in := &installer{dir: "", start: true}
	args := os.Args[1:]
	for i := 0; i < len(args); i++ {
		switch strings.ToLower(args[i]) {
		case "--dir", "-d":
			if i+1 < len(args) {
				in.dir = args[i+1]
				i++
			}
		case "--silent", "/s":
			in.silent = true
		case "--no-start":
			in.start = false
		case "--help", "-h", "/?":
			msgBox(appName+" 安装程序", "老板日程 "+appVer+"\n\n双击直接安装到 %LOCALAPPDATA%\\老板日程\n\n高级用法（命令行）：\n  老板日程-安装程序.exe --dir \"D:\\老板日程\"\n  老板日程-安装程序.exe --silent\n  老板日程-安装程序.exe --no-start", 0x40)
			return
		}
	}

	if in.dir == "" {
		in.dir = filepath.Join(os.Getenv("LOCALAPPDATA"), appName)
	}
	abs, err := filepath.Abs(in.dir)
	if err == nil {
		in.dir = abs
	}
	if err := os.MkdirAll(in.dir, 0o755); err != nil {
		msgBox(appName+" 安装失败", "目录建不了：\n"+in.dir+"\n\n"+err.Error(), 0x10)
		return
	}

	if f, err := os.OpenFile(filepath.Join(in.dir, "installer.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
		in.logF = f
		defer f.Close()
	}
	in.logf("安装开始 dir=%s silent=%v start=%v ver=%s", in.dir, in.silent, in.start, appVer)

	// 已经装过：先停掉旧服务，避免 exe 被占用
	if _, err := os.Stat(filepath.Join(in.dir, "launcher.ps1")); err == nil {
		code := in.runLauncher("stop")
		in.logf("旧服务 stop exit=%d", code)
		time.Sleep(800 * time.Millisecond)
	}

	n, err := in.extract()
	if err != nil {
		in.logf("解压失败：%v", err)
		msgBox(appName+" 安装失败", "解压失败：\n"+err.Error()+"\n\n日志："+filepath.Join(in.dir, "installer.log"), 0x10)
		return
	}
	in.logf("解压 %d 个文件", n)

	panel := filepath.Join(in.dir, "老板日程面板.exe")
	desktop := ""
	// 桌面与开始菜单
	if prof := os.Getenv("USERPROFILE"); prof != "" {
		desktop = filepath.Join(prof, "Desktop")
		if _, err := os.Stat(desktop); err != nil {
			desktop = filepath.Join(prof, "OneDrive", "Desktop")
		}
		in.shortcut(desktop, appName, panel, in.dir)
	}
	appdata := os.Getenv("APPDATA")
	if appdata != "" {
		in.shortcut(filepath.Join(appdata, "Microsoft", "Windows", "Start Menu", "Programs"), appName, panel, in.dir)
	}

	started := false
	busy := false
	if in.start {
		code := in.runLauncher("start")
		in.logf("start exit=%d", code)
		switch code {
		case 0:
			started = true
		case 2:
			busy = true
		}
	}

	if !in.silent {
		body := "装好了：" + in.dir
		if busy {
			body += "\n\n端口 18888 被别的程序占着，服务没起来。\n双击桌面的「" + appName + "」面板，用「改端口并启动」或「结束它并启动」。"
		} else if started {
			body += "\n服务已启动，网页已打开。桌面上有「" + appName + "」快捷方式。"
		} else if !in.start {
			body += "\n按你的要求没有启动服务，双击桌面「" + appName + "」面板就能起。"
		} else {
			body += "\n服务没起来，双击桌面「" + appName + "」面板看原因。"
		}
		msgBox(appName+" "+appVer, body, 0x40)
	}

	if started {
		_ = hiddenCmd("cmd", "/c", "start", "", "http://127.0.0.1:18888/").Start()
	}
	in.logf("安装完成")
	_ = procFree.Find()
}
