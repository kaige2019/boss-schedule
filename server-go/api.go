package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

var (
	categories = []string{"meeting", "travel", "reception", "personal", "other"}
	statuses   = []string{"pending", "confirmed", "done", "canceled"}
	priorities = []string{"high", "normal", "low"}
)

const selectBase = `
  SELECT s.id, s.boss_id, s.title, s.category, s.status, s.priority, s.all_day,
         s.start_at, s.end_at, s.place, s.attendees, s.note,
         s.created_by, s.created_at, s.updated_at,
         COALESCE(b.name,'') AS boss_name, COALESCE(b.color,'') AS boss_color
  FROM schedules s
  LEFT JOIN bosses b ON b.id = s.boss_id
`

type Schedule struct {
	ID          int64  `json:"id"`
	BossID      *int64 `json:"boss_id"`
	BossName    string `json:"boss_name"`
	BossColor   string `json:"boss_color"`
	Title       string `json:"title"`
	Category    string `json:"category"`
	Status      string `json:"status"`
	Priority    string `json:"priority"`
	AllDay      bool   `json:"all_day"`
	StartAt     string `json:"start_at"`
	EndAt       any    `json:"end_at"`
	Place       string `json:"place"`
	Attendees   string `json:"attendees"`
	Note        string `json:"note"`
	CreatedBy   string `json:"created_by"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at"`
}

func scanSchedule(rows interface {
	Scan(dest ...any) error
}) (*Schedule, error) {
	var (
		s     Schedule
		bossID sql.NullInt64
		endAt  sql.NullString
		allDay int
	)
	err := rows.Scan(&s.ID, &bossID, &s.Title, &s.Category, &s.Status, &s.Priority, &allDay,
		&s.StartAt, &endAt, &s.Place, &s.Attendees, &s.Note,
		&s.CreatedBy, &s.CreatedAt, &s.UpdatedAt, &s.BossName, &s.BossColor)
	if err != nil {
		return nil, err
	}
	if bossID.Valid {
		v := bossID.Int64
		s.BossID = &v
	}
	s.AllDay = allDay != 0
	if endAt.Valid {
		s.EndAt = endAt.String
	} else {
		s.EndAt = nil
	}
	return &s, nil
}

func (a *App) Routes() http.Handler {
	mux := http.NewServeMux()

	// 公开
	mux.HandleFunc("GET /api/health", a.handleHealth)
	mux.HandleFunc("GET /healthz", a.handleHealth)
	mux.HandleFunc("POST /api/login", a.handleLogin)
	mux.HandleFunc("POST /api/register", a.handleRegister)

	// 需要登录
	mux.HandleFunc("GET /api/me", a.withAuth(a.handleMe))
	mux.HandleFunc("GET /api/users", a.withAuth(a.handleUsers))
	mux.HandleFunc("POST /api/logout", a.withAuth(a.handleLogout))
	mux.HandleFunc("POST /api/password", a.withAuth(a.handlePassword))

	mux.HandleFunc("GET /api/bosses", a.withAuth(a.handleBossList))
	mux.HandleFunc("POST /api/bosses", a.withAuth(a.handleBossCreate))
	mux.HandleFunc("PATCH /api/bosses/{id}", a.withAuth(a.handleBossUpdate))
	mux.HandleFunc("DELETE /api/bosses/{id}", a.withAuth(a.handleBossDelete))

	mux.HandleFunc("GET /api/schedules", a.withAuth(a.handleScheduleList))
	mux.HandleFunc("GET /api/schedules/{id}", a.withAuth(a.handleScheduleGet))
	mux.HandleFunc("POST /api/schedules", a.withAuth(a.handleScheduleCreate))
	mux.HandleFunc("PATCH /api/schedules/{id}", a.withAuth(a.handleScheduleUpdate))
	mux.HandleFunc("DELETE /api/schedules/{id}", a.withAuth(a.handleScheduleDelete))

	mux.HandleFunc("GET /api/logs", a.withAuth(a.handleLogs))
	mux.HandleFunc("GET /api/logs/file", a.withAuth(a.handleLogFile))
	mux.HandleFunc("GET /api/net", a.withAuth(a.handleNet))
	mux.HandleFunc("GET /api/export.ics", a.withAuth(a.handleICS))

	mux.HandleFunc("/", a.handleStatic)
	return mux
}

/* ---------------- 中间件 ---------------- */

func (a *App) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, ok := a.sessionUser(r)
		if !ok {
			writeErr(w, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		r = r.WithContext(withUser(r.Context(), u))
		next(w, r)
	}
}

/* ---------------- health / me ---------------- */

func (a *App) handleHealth(w http.ResponseWriter, r *http.Request) {
	if err := a.DB.Ping(); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "db": "down", "message": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "version": a.Version, "db": "up", "engine": "sqlite-go",
		"uptime": int64(time.Since(a.StartedAt).Seconds()),
	})
}

func (a *App) handleMe(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	var n int
	_ = a.DB.QueryRow("SELECT count(*) FROM bosses").Scan(&n)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":       map[string]any{"name": u.Username, "id": u.ID},
		"boss_count": n,
		"version":    a.Version,
	})
}

/* ---------------- 使用者 ---------------- */

// handleUsers 列出所有能登录的账号（密码不返回）
func (a *App) handleUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := a.DB.Query(`
	  SELECT u.id, u.username, u.created_at,
	         (SELECT count(*) FROM schedules s WHERE s.created_by = u.username) AS n
	  FROM users u ORDER BY u.id`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	defer rows.Close()
	me := userFrom(r)
	out := []map[string]any{}
	for rows.Next() {
		var (
			id      int64
			name    string
			created string
			n       int
		)
		if rows.Scan(&id, &name, &created, &n) != nil {
			continue
		}
		out = append(out, map[string]any{
			"id": id, "username": name, "created_at": created,
			"schedule_count": n, "is_me": id == me.ID,
		})
	}
	writeJSON(w, http.StatusOK, out)
}

/* ---------------- bosses ---------------- */

func (a *App) handleBossList(w http.ResponseWriter, r *http.Request) {
	rows, err := a.DB.Query("SELECT id, name, title, color FROM bosses ORDER BY sort, id")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id int64
		var name, title, color string
		if err := rows.Scan(&id, &name, &title, &color); err != nil {
			continue
		}
		out = append(out, map[string]any{"id": id, "name": name, "title": title, "color": color})
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) handleBossCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name  string `json:"name"`
		Title string `json:"title"`
		Color string `json:"color"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "请求格式不对")
		return
	}
	name := clampText(body.Name, 40)
	if name == "" {
		writeErr(w, http.StatusBadRequest, "invalid", "请填写称呼")
		return
	}
	color := clampText(body.Color, 20)
	if color == "" {
		color = "#4a63e7"
	}
	var maxSort int
	_ = a.DB.QueryRow("SELECT COALESCE(max(sort), -1) FROM bosses").Scan(&maxSort)
	res, err := a.DB.Exec("INSERT INTO bosses (name, title, color, sort, created_at) VALUES (?,?,?,?,?)",
		name, clampText(body.Title, 40), color, maxSort+1, nowIso())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	id, _ := res.LastInsertId()
	writeJSON(w, http.StatusCreated, map[string]any{"id": id, "name": name, "title": clampText(body.Title, 40), "color": color})
}

func (a *App) handleBossUpdate(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var curName, curTitle, curColor string
	if err := a.DB.QueryRow("SELECT name, title, color FROM bosses WHERE id = ?", id).Scan(&curName, &curTitle, &curColor); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "对象不存在")
		return
	}
	var body struct {
		Name  *string `json:"name"`
		Title *string `json:"title"`
		Color *string `json:"color"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body)
	if body.Name != nil {
		curName = clampText(*body.Name, 40)
	}
	if body.Title != nil {
		curTitle = clampText(*body.Title, 40)
	}
	if body.Color != nil {
		curColor = clampText(*body.Color, 20)
	}
	_, err := a.DB.Exec("UPDATE bosses SET name = ?, title = ?, color = ? WHERE id = ?", curName, curTitle, curColor, id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "name": curName, "title": curTitle, "color": curColor})
}

func (a *App) handleBossDelete(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	_, _ = a.DB.Exec("DELETE FROM bosses WHERE id = ?", id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

/* ---------------- schedules ---------------- */

func (a *App) handleScheduleList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	where := []string{}
	args := []any{}

	if v := strings.TrimSpace(q.Get("from")); v != "" {
		t, err := parseTime(v)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid", "from 不是合法时间")
			return
		}
		iso := isoOf(t)
		args = append(args, iso, iso)
		where = append(where, "(COALESCE(s.end_at, s.start_at) >= ? OR s.start_at >= ?)")
	}
	if v := strings.TrimSpace(q.Get("to")); v != "" {
		t, err := parseTime(v)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid", "to 不是合法时间")
			return
		}
		args = append(args, isoOf(t))
		where = append(where, "s.start_at < ?")
	}
	if v := strings.TrimSpace(q.Get("boss_id")); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			args = append(args, n)
			where = append(where, "s.boss_id = ?")
		}
	}
	if v := oneOf(q.Get("status"), statuses); v != "" {
		args = append(args, v)
		where = append(where, "s.status = ?")
	}
	if v := clampText(q.Get("q"), 60); v != "" {
		like := "%" + v + "%"
		args = append(args, like, like, like, like)
		where = append(where, "(s.title LIKE ? OR s.place LIKE ? OR s.attendees LIKE ? OR s.note LIKE ?)")
	}

	limit := 800
	if n, err := strconv.Atoi(q.Get("limit")); err == nil && n > 0 {
		limit = n
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 3000 {
		limit = 3000
	}

	sqlText := selectBase
	if len(where) > 0 {
		sqlText += " WHERE " + strings.Join(where, " AND ")
	}
	sqlText += fmt.Sprintf(" ORDER BY s.start_at ASC, s.id ASC LIMIT %d", limit)

	rows, err := a.DB.Query(sqlText, args...)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	defer rows.Close()
	out := []*Schedule{}
	for rows.Next() {
		s, err := scanSchedule(rows)
		if err != nil {
			continue
		}
		out = append(out, s)
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) loadSchedule(id int64) (*Schedule, error) {
	row := a.DB.QueryRow(selectBase+" WHERE s.id = ?", id)
	return scanSchedule(row)
}

func (a *App) handleScheduleGet(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	s, err := a.loadSchedule(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "日程不存在")
		return
	}
	writeJSON(w, http.StatusOK, s)
}

type payload struct {
	Title     string
	BossID    *int64
	Category  string
	Status    string
	Priority  string
	AllDay    bool
	StartAt   time.Time
	EndAt     *time.Time
	Place     string
	Attendees string
	Note      string
}

func (a *App) readPayload(body map[string]any) (*payload, string) {
	p := &payload{Category: "meeting", Status: "confirmed", Priority: "normal"}
	title, _ := body["title"].(string)
	p.Title = clampText(title, 120)

	if v, ok := body["category"]; ok {
		p.Category = oneOf(fmt.Sprint(v), categories)
	}
	if v, ok := body["status"]; ok {
		p.Status = oneOf(fmt.Sprint(v), statuses)
	}
	if v, ok := body["priority"]; ok {
		p.Priority = oneOf(fmt.Sprint(v), priorities)
	}
	if v, ok := body["all_day"]; ok {
		p.AllDay = truthy(v)
	}
	if v, ok := body["boss_id"]; ok {
		p.BossID = toBossID(v)
	}
	if v, ok := body["place"]; ok {
		p.Place = clampText(fmt.Sprint(v), 120)
	}
	if v, ok := body["attendees"]; ok {
		p.Attendees = clampText(fmt.Sprint(v), 200)
	}
	if v, ok := body["note"]; ok {
		p.Note = clampText(fmt.Sprint(v), 1000)
	}
	if v, ok := body["start_at"]; ok && fmt.Sprint(v) != "" {
		t, err := parseTime(fmt.Sprint(v))
		if err != nil {
			return nil, "开始时间不是合法时间"
		}
		p.StartAt = t
	}
	if v, ok := body["end_at"]; ok && fmt.Sprint(v) != "" && fmt.Sprint(v) != "<nil>" {
		t, err := parseTime(fmt.Sprint(v))
		if err != nil {
			return nil, "结束时间不是合法时间"
		}
		p.EndAt = &t
	}
	if p.EndAt != nil && !p.StartAt.IsZero() && p.EndAt.Before(p.StartAt) {
		return nil, "结束时间不能早于开始时间"
	}
	return p, ""
}

func (a *App) findDuplicates(p *payload, excludeID int64) []map[string]any {
	day := p.StartAt.UTC().Format("2006-01-02")
	rows, err := a.DB.Query("SELECT id, title, start_at FROM schedules WHERE substr(start_at,1,10) = ? AND title = ? AND id != ?", day, p.Title, excludeID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id int64
		var title, start string
		if rows.Scan(&id, &title, &start) == nil {
			out = append(out, map[string]any{"id": id, "title": title, "start_at": start})
		}
	}
	return out
}

func (a *App) handleScheduleCreate(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "请求格式不对")
		return
	}
	p, errMsg := a.readPayload(body)
	if errMsg != "" {
		writeErr(w, http.StatusBadRequest, "invalid", errMsg)
		return
	}
	if p.Title == "" {
		writeErr(w, http.StatusBadRequest, "invalid", "请填写日程标题")
		return
	}
	if p.StartAt.IsZero() {
		writeErr(w, http.StatusBadRequest, "invalid", "请选择日期")
		return
	}
	if p.BossID == nil {
		var id int64
		if err := a.DB.QueryRow("SELECT id FROM bosses ORDER BY sort, id LIMIT 1").Scan(&id); err == nil {
			p.BossID = &id
		}
	}
	// 添加人一律取登录账号，避免冒名
	actor := userFrom(r).Username
	dup := a.findDuplicates(p, 0)
	now := nowIso()

	var bossArg any
	if p.BossID != nil {
		bossArg = *p.BossID
	}
	var endArg any
	if p.EndAt != nil {
		endArg = isoOf(*p.EndAt)
	}
	res, err := a.DB.Exec(`INSERT INTO schedules
      (boss_id, title, category, status, priority, all_day, start_at, end_at, place, attendees, note,
       created_by, created_by_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		bossArg, p.Title, p.Category, p.Status, p.Priority, boolInt(p.AllDay), isoOf(p.StartAt), endArg,
		p.Place, p.Attendees, p.Note, actor, strconv.FormatInt(userFrom(r).ID, 10), now, now)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	id, _ := res.LastInsertId()
	a.logOp(&id, "add", actor, p.Title, fmtLocal(isoOf(p.StartAt)))
	s, _ := a.loadSchedule(id)
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": s.ID, "boss_id": s.BossID, "boss_name": s.BossName, "boss_color": s.BossColor,
		"title": s.Title, "category": s.Category, "status": s.Status, "priority": s.Priority,
		"all_day": s.AllDay, "start_at": s.StartAt, "end_at": s.EndAt, "place": s.Place,
		"attendees": s.Attendees, "note": s.Note, "created_by": s.CreatedBy,
		"created_at": s.CreatedAt, "updated_at": s.UpdatedAt, "duplicates": dup,
	})
}

func (a *App) handleScheduleUpdate(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var cur *Schedule
	cur, err := a.loadSchedule(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "日程不存在")
		return
	}
	var body map[string]any
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "请求格式不对")
		return
	}
	// 局部更新：没传的字段沿用当前值
	merged := map[string]any{
		"title": cur.Title, "category": cur.Category, "status": cur.Status, "priority": cur.Priority,
		"all_day": cur.AllDay, "start_at": cur.StartAt, "place": cur.Place,
		"attendees": cur.Attendees, "note": cur.Note,
	}
	if cur.BossID != nil {
		merged["boss_id"] = *cur.BossID
	}
	if cur.EndAt != nil {
		merged["end_at"] = cur.EndAt
	}
	for k, v := range body {
		merged[k] = v
	}
	p, errMsg := a.readPayload(merged)
	if errMsg != "" {
		writeErr(w, http.StatusBadRequest, "invalid", errMsg)
		return
	}
	if p.Title == "" {
		writeErr(w, http.StatusBadRequest, "invalid", "请填写日程标题")
		return
	}
	newIso := isoOf(p.StartAt)
	var bossArg any
	if p.BossID != nil {
		bossArg = *p.BossID
	}
	var endArg any
	if p.EndAt != nil {
		endArg = isoOf(*p.EndAt)
	}
	if _, err := a.DB.Exec(`UPDATE schedules SET
       boss_id = ?, title = ?, category = ?, status = ?, priority = ?, all_day = ?,
       start_at = ?, end_at = ?, place = ?, attendees = ?, note = ?, updated_at = ?
     WHERE id = ?`,
		bossArg, p.Title, p.Category, p.Status, p.Priority, boolInt(p.AllDay),
		newIso, endArg, p.Place, p.Attendees, p.Note, nowIso(), id); err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}

	actor := strings.TrimSpace(userFrom(r).Username)
	if v, ok := body["actor"].(string); ok && strings.TrimSpace(v) != "" {
		actor = clampText(v, 40)
	}
	oldDay := ""
	if len(cur.StartAt) >= 10 {
		oldDay = cur.StartAt[:10]
	}
	newDay := ""
	if len(newIso) >= 10 {
		newDay = newIso[:10]
	}
	if oldDay != "" && oldDay != newDay {
		a.logOp(&id, "move", actor, p.Title, fmtLocal(cur.StartAt)+" → "+fmtLocal(newIso))
	} else {
		a.logOp(&id, "update", actor, p.Title, fmtLocal(newIso))
	}

	s, _ := a.loadSchedule(id)
	dup := a.findDuplicates(p, id)
	writeJSON(w, http.StatusOK, map[string]any{
		"id": s.ID, "boss_id": s.BossID, "boss_name": s.BossName, "boss_color": s.BossColor,
		"title": s.Title, "category": s.Category, "status": s.Status, "priority": s.Priority,
		"all_day": s.AllDay, "start_at": s.StartAt, "end_at": s.EndAt, "place": s.Place,
		"attendees": s.Attendees, "note": s.Note, "created_by": s.CreatedBy,
		"created_at": s.CreatedAt, "updated_at": s.UpdatedAt, "duplicates": dup,
	})
}

func (a *App) handleScheduleDelete(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	cur, err := a.loadSchedule(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "日程不存在")
		return
	}
	if _, err := a.DB.Exec("DELETE FROM schedules WHERE id = ?", id); err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	actor := strings.TrimSpace(userFrom(r).Username)
	if v := strings.TrimSpace(r.URL.Query().Get("actor")); v != "" {
		actor = clampText(v, 40)
	}
	a.logOp(&id, "delete", actor, cur.Title, fmtLocal(cur.StartAt))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

/* ---------------- logs / net / ics ---------------- */

func (a *App) handleLogs(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 {
		limit = n
	}
	if limit > 500 {
		limit = 500
	}
	rows, err := a.DB.Query("SELECT id, schedule_id, action, actor, title, detail, created_at FROM op_logs ORDER BY id DESC LIMIT ?", limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var (
			id       int64
			sid      sql.NullInt64
			action   string
			actor    string
			title    string
			detail   string
			created  string
		)
		if rows.Scan(&id, &sid, &action, &actor, &title, &detail, &created) != nil {
			continue
		}
		var sidVal any
		if sid.Valid {
			sidVal = sid.Int64
		}
		out = append(out, map[string]any{
			"id": id, "schedule_id": sidVal, "action": action, "actor": actor,
			"title": title, "detail": detail, "created_at": created,
		})
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) handleNet(w http.ResponseWriter, r *http.Request) {
	type lan struct {
		Name string `json:"name"`
		IP   string `json:"ip"`
		URL  string `json:"url"`
	}
	ips := []lan{}
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, ad := range addrs {
			ipnet, ok := ad.(*net.IPNet)
			if !ok {
				continue
			}
			v4 := ipnet.IP.To4()
			if v4 == nil {
				continue
			}
			ips = append(ips, lan{Name: ifc.Name, IP: v4.String(), URL: fmt.Sprintf("http://%s:%d/", v4.String(), a.Port)})
		}
	}
	rank := func(ip string) int {
		switch {
		case strings.HasPrefix(ip, "192.168."):
			return 0
		case strings.HasPrefix(ip, "10."):
			return 1
		case strings.HasPrefix(ip, "172."):
			return 2
		default:
			return 3
		}
	}
	sort.SliceStable(ips, func(i, j int) bool { return rank(ips[i].IP) < rank(ips[j].IP) })
	writeJSON(w, http.StatusOK, map[string]any{
		"port":  a.Port,
		"local": fmt.Sprintf("http://127.0.0.1:%d/", a.Port),
		"lan":   ips,
	})
}

func (a *App) handleICS(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	where := []string{}
	args := []any{}
	if v := strings.TrimSpace(q.Get("from")); v != "" {
		if t, err := parseTime(v); err == nil {
			args = append(args, isoOf(t))
			where = append(where, "s.start_at >= ?")
		}
	}
	if v := strings.TrimSpace(q.Get("to")); v != "" {
		if t, err := parseTime(v); err == nil {
			args = append(args, isoOf(t))
			where = append(where, "s.start_at < ?")
		}
	}
	if v := strings.TrimSpace(q.Get("boss_id")); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			args = append(args, n)
			where = append(where, "s.boss_id = ?")
		}
	}
	sqlText := selectBase
	if len(where) > 0 {
		sqlText += " WHERE " + strings.Join(where, " AND ")
	}
	sqlText += " ORDER BY s.start_at ASC LIMIT 2000"

	rows, err := a.DB.Query(sqlText, args...)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
		return
	}
	defer rows.Close()

	lines := []string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//DooTask//Boss Schedule//CN",
		"CALSCALE:GREGORIAN",
		"X-WR-CALNAME:老板日程",
	}
	stamp := func(t time.Time) string { return t.UTC().Format("20060102T150405Z") }
	for rows.Next() {
		s, err := scanSchedule(rows)
		if err != nil {
			continue
		}
		start, err := parseTime(s.StartAt)
		if err != nil {
			continue
		}
		end := start.Add(30 * time.Minute)
		if v, ok := s.EndAt.(string); ok && v != "" {
			if t, err := parseTime(v); err == nil {
				end = t
			}
		}
		desc := []string{}
		if s.BossName != "" {
			desc = append(desc, "对象："+s.BossName)
		}
		if s.Attendees != "" {
			desc = append(desc, "参与人："+s.Attendees)
		}
		if s.Note != "" {
			desc = append(desc, s.Note)
		}
		status := "CONFIRMED"
		if s.Status == "canceled" {
			status = "CANCELLED"
		} else if s.Status == "pending" {
			status = "TENTATIVE"
		}
		lines = append(lines,
			"BEGIN:VEVENT",
			fmt.Sprintf("UID:boss-schedule-%d@dootask", s.ID),
			"DTSTAMP:"+stamp(time.Now()),
			"DTSTART:"+stamp(start),
			"DTEND:"+stamp(end),
			"SUMMARY:"+icsText(s.Title),
			"LOCATION:"+icsText(s.Place),
			"DESCRIPTION:"+icsText(strings.Join(desc, "\n")),
			"STATUS:"+status,
			"END:VEVENT",
		)
	}
	lines = append(lines, "END:VCALENDAR")
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="boss-schedule.ics"; filename*=UTF-8''`+urlEncode("老板日程.ics"))
	_, _ = w.Write([]byte(strings.Join(lines, "\r\n")))
}

/* ---------------- 小工具 ---------------- */

func clampText(v any, max int) string {
	s := strings.TrimSpace(fmt.Sprint(v))
	if s == "<nil>" {
		s = ""
	}
	r := []rune(s)
	if len(r) > max {
		r = r[:max]
	}
	return string(r)
}

func oneOf(v string, allowed []string) string {
	v = strings.TrimSpace(v)
	for _, a := range allowed {
		if v == a {
			return v
		}
	}
	return ""
}

func toBossID(v any) *int64 {
	switch t := v.(type) {
	case float64:
		if t > 0 {
			n := int64(t)
			return &n
		}
	case int64:
		if t > 0 {
			return &t
		}
	case string:
		s := strings.TrimSpace(t)
		if s == "" {
			return nil
		}
		if n, err := strconv.ParseInt(s, 10, 64); err == nil && n > 0 {
			return &n
		}
	}
	return nil
}

func truthy(v any) bool {
	switch t := v.(type) {
	case bool:
		return t
	case float64:
		return t != 0
	case string:
		s := strings.ToLower(strings.TrimSpace(t))
		return s == "1" || s == "true" || s == "yes"
	}
	return false
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	raw := r.PathValue("id")
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "invalid", "id 不合法")
		return 0, false
	}
	return id, true
}

func icsText(v string) string {
	v = strings.ReplaceAll(v, `\`, `\\`)
	v = strings.ReplaceAll(v, ";", `\;`)
	v = strings.ReplaceAll(v, ",", `\,`)
	v = strings.ReplaceAll(v, "\r\n", `\n`)
	v = strings.ReplaceAll(v, "\n", `\n`)
	return v
}

func urlEncode(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' {
			b.WriteByte(c)
		} else {
			b.WriteString(fmt.Sprintf("%%%02X", c))
		}
	}
	return b.String()
}
