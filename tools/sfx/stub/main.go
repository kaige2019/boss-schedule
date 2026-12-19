// 自解压壳：读自己尾部的载荷（zip）解到目标目录，然后启动里面的主程序。
// 打包时由 packer.exe 调用，不用手改。
package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

const magic = "BSFXPKG1"

var (
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	user32   = syscall.NewLazyDLL("user32.dll")
	msgBox   = user32.NewProc("MessageBoxW")
	shellEx  = syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteW")
)

type footer struct {
	Name    string   `json:"name"`
	Target  string   `json:"target"`
	Run     string   `json:"run"`
	Args    []string `json:"args"`
	OpenURL string   `json:"openurl"`
	ZipLen  int64    `json:"ziplen"`
}

func w(s string) *uint16 {
	p, _ := syscall.UTF16PtrFromString(s)
	return p
}

func quiet() bool { return os.Getenv("BSFX_QUIET") == "1" }

func alert(title, text string) {
	if quiet() {
		return
	}
	msgBox.Call(0, uintptr(unsafe.Pointer(w(text))), uintptr(unsafe.Pointer(w(title))), 0x40)
}

func die(title, text string) {
	msgBox.Call(0, uintptr(unsafe.Pointer(w(text))), uintptr(unsafe.Pointer(w(title))), 0x10)
	os.Exit(1)
}

func readFooter(exePath string) (footer, int64, int64, error) {
	var f footer
	fh, err := os.Open(exePath)
	if err != nil {
		return f, 0, 0, err
	}
	defer fh.Close()
	st, err := fh.Stat()
	if err != nil {
		return f, 0, 0, err
	}
	size := st.Size()
	if size < 1024 {
		return f, 0, 0, io.ErrUnexpectedEOF
	}
	tail := make([]byte, 16)
	if _, err := fh.ReadAt(tail, size-16); err != nil {
		return f, 0, 0, err
	}
	if string(tail[8:]) != magic {
		return f, 0, 0, io.ErrUnexpectedEOF
	}
	footLen := int64(binary.LittleEndian.Uint64(tail[:8]))
	if footLen <= 0 || footLen > size-16 {
		return f, 0, 0, io.ErrUnexpectedEOF
	}
	buf := make([]byte, footLen)
	if _, err := fh.ReadAt(buf, size-16-footLen); err != nil {
		return f, 0, 0, err
	}
	if err := json.Unmarshal(buf, &f); err != nil {
		return f, 0, 0, err
	}
	return f, size - 16 - footLen - f.ZipLen, footLen, nil
}

func extract(zipBytes []byte, target string) (int, error) {
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		return 0, err
	}
	n := 0
	for _, f := range zr.File {
		name := filepath.FromSlash(f.Name)
		if strings.Contains(name, "..") {
			continue
		}
		full := filepath.Join(target, name)
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(full, 0o755); err != nil {
				return n, err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return n, err
		}
		rc, err := f.Open()
		if err != nil {
			return n, err
		}
		out, err := os.OpenFile(full, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
		if err != nil {
			rc.Close()
			return n, err
		}
		_, err = io.Copy(out, rc)
		out.Close()
		rc.Close()
		if err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func openURL(u string) {
	shellEx.Call(0, uintptr(unsafe.Pointer(w("open"))), uintptr(unsafe.Pointer(w(u))), 0, 0, 1)
}

func main() {
	exe, err := os.Executable()
	if err != nil {
		die("解压失败", err.Error())
	}
	f, payload, footLen, err := readFooter(exe)
	if err != nil {
		die("这不是一个完整的自解压程序", "文件可能没下载完整："+err.Error())
	}

	target := f.Target
	if target == "" {
		target = filepath.Join(os.Getenv("LOCALAPPDATA"), f.Name)
	}
	target = os.ExpandEnv(strings.ReplaceAll(target, "%LOCALAPPDATA%", os.Getenv("LOCALAPPDATA")))

	raw, err := os.ReadFile(exe)
	if err != nil {
		die("解压失败", err.Error())
	}
	if payload < 0 || payload >= int64(len(raw))-16-footLen {
		die("解压失败", "载荷位置不对，文件可能损坏")
	}
	zipBytes := raw[payload : int64(len(raw))-16-footLen]

	if err := os.MkdirAll(target, 0o755); err != nil {
		die("建目录失败", target+"\n"+err.Error())
	}
	n, err := extract(zipBytes, target)
	if err != nil {
		die("解压失败", err.Error())
	}

	logLine := filepath.Join(target, "install.log")
	os.WriteFile(logLine, []byte("files="+itoa(n)+" target="+target+"\n"), 0o644)

	if f.Run != "" {
		runPath := filepath.Join(target, filepath.FromSlash(f.Run))
		if _, err := os.Stat(runPath); err == nil {
			c := exec.Command(runPath, f.Args...)
			c.Dir = target
			c.Start()
		}
	}
	if f.OpenURL != "" {
		openURL(f.OpenURL)
	}
	alert(f.Name, "已解压 "+itoa(n)+" 个文件到：\n"+target+"\n\n装好可以直接用，删掉这个 exe 不影响。")
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
