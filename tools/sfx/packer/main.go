// 把一整个程序目录压成单个自解压 exe。
// 用法：双击（打包自己所在目录），或 打包工具.exe <目录> [-o 输出.exe] [-n 名称] [-r 主程序.exe] [-u 打开网址]
package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

const magic = "BSFXPKG1"

//go:embed stub.bin
var stubBytes []byte

var msgBox = syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")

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
	if quiet() {
		os.Stderr.WriteString(title + ": " + text + "\n")
		os.Exit(1)
	}
	msgBox.Call(0, uintptr(unsafe.Pointer(w(text))), uintptr(unsafe.Pointer(w(title))), 0x10)
	os.Exit(1)
}

var skipNames = map[string]bool{
	"logs": true, "备份": true, "升级前": true, "node_modules": true, ".git": true,
}

func shouldSkip(path string, info os.FileInfo, root, outPath string) bool {
	abs, _ := filepath.Abs(path)
	if outPath != "" && strings.EqualFold(abs, outPath) {
		return true
	}
	if info.IsDir() {
		base := filepath.Base(path)
		if skipNames[base] || strings.HasPrefix(base, "升级前_") {
			return true
		}
	}
	base := filepath.Base(path)
	// 数据库随程序走，但运行中的 sqlite 可能被锁，交给用户决定：默认带上
	_ = base
	return false
}

func buildZip(root, outPath string) ([]byte, int, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	count := 0
	err := filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		if p == root {
			return nil
		}
		if shouldSkip(p, info, root, outPath) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return nil
		}
		name := filepath.ToSlash(rel)
		if info.IsDir() {
			_, err := zw.Create(name + "/")
			return err
		}
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			return nil
		}
		hdr.Name = name
		hdr.Method = zip.Deflate
		dst, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		src, err := os.Open(p)
		if err != nil {
			return nil // 被占用的文件跳过，别让整个打包失败
		}
		_, err = io.Copy(dst, src)
		src.Close()
		if err == nil {
			count++
		}
		return nil
	})
	if err != nil {
		return nil, count, err
	}
	if err := zw.Close(); err != nil {
		return nil, count, err
	}
	return buf.Bytes(), count, nil
}

func main() {
	exe, _ := os.Executable()
	exeDir := filepath.Dir(exe)

	var dir, out, name, run, url string
	rest := os.Args[1:]
	var runArgs []string
	for i := 0; i < len(rest); i++ {
		a := rest[i]
		next := func() string {
			if i+1 < len(rest) {
				i++
				return rest[i]
			}
			return ""
		}
		switch a {
		case "-o", "--out":
			out = next()
		case "-n", "--name":
			name = next()
		case "-r", "--run":
			run = next()
		case "-u", "--url":
			url = next()
		case "--":
			runArgs = rest[i+1:]
			i = len(rest)
		default:
			if !strings.HasPrefix(a, "-") && dir == "" {
				dir = a
			}
		}
	}

	if dir == "" {
		dir = exeDir
	}
	dir, _ = filepath.Abs(dir)
	st, err := os.Stat(dir)
	if err != nil || !st.IsDir() {
		die("打包失败", "找不到这个目录：\n"+dir)
	}
	if name == "" {
		name = filepath.Base(dir)
	}
	if out == "" {
		out = filepath.Join(filepath.Dir(dir), name+".exe")
	}
	out, _ = filepath.Abs(out)
	if strings.EqualFold(out, exe) {
		die("打包失败", "输出文件就是打包工具自己，换个位置吧")
	}

	zipBytes, count, err := buildZip(dir, out)
	if err != nil {
		die("打包失败", "压缩出错："+err.Error())
	}
	if count == 0 {
		die("没有可打包的文件", "这个目录是空的：\n"+dir)
	}

	// 默认主程序：目录根上第一个 exe，排除输出文件
	if run == "" {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".exe") {
				continue
			}
			run = e.Name()
			break
		}
	}

	f := struct {
		Name    string   `json:"name"`
		Target  string   `json:"target"`
		Run     string   `json:"run"`
		Args    []string `json:"args"`
		OpenURL string   `json:"openurl"`
		ZipLen  int64    `json:"ziplen"`
	}{
		Name:    name,
		Target:  "",
		Run:     run,
		Args:    runArgs,
		OpenURL: url,
		ZipLen:  int64(len(zipBytes)),
	}
	foot, err := json.Marshal(f)
	if err != nil {
		die("打包失败", err.Error())
	}

	var outBuf bytes.Buffer
	outBuf.Write(stubBytes)
	outBuf.Write(zipBytes)
	outBuf.Write(foot)
	var lenBuf [8]byte
	binary.LittleEndian.PutUint64(lenBuf[:], uint64(len(foot)))
	outBuf.Write(lenBuf[:])
	outBuf.WriteString(magic)

	if err := os.WriteFile(out, outBuf.Bytes(), 0o755); err != nil {
		die("写入失败", out+"\n"+err.Error())
	}

	info, _ := os.Stat(out)
	sizeMB := float64(info.Size()) / 1024 / 1024
	alert("打包完成", "已打包 "+itoa(count)+" 个文件 →\n"+out+
		"\n\n大小 "+ftoa(sizeMB)+" MB"+
		"\n双击这个 exe 就会解到 %LOCALAPPDATA%\\"+name+" 并启动"+
		func() string {
			if run != "" {
				return "（主程序：" + run + "）"
			}
			return ""
		}())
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

func ftoa(v float64) string {
	whole := int64(v)
	frac := int64((v-float64(whole))*10 + 0.5)
	if frac >= 10 {
		whole++
		frac = 0
	}
	return itoa(int(whole)) + "." + itoa(int(frac))
}
