package monitor

type Result struct {
	OK        bool
	Total     int
	Succeeded int
	Failed    int
}
