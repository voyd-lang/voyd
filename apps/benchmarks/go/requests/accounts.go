package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"sync/atomic"
	"syscall"
	"time"
)

type accounts struct {
	rates                               [4096]byte
	file                                *os.File
	client                              http.Client
	upstream                            string
	memoryReads, fileReads, remoteReads atomic.Uint64
}

func openAccounts(settings string) (*accounts, error) {
	var cfg struct {
		Path              string
		Port, Concurrency int
	}
	if err := json.Unmarshal([]byte(settings), &cfg); err != nil {
		return nil, err
	}
	file, err := os.Open(cfg.Path)
	if err != nil {
		return nil, err
	}
	a := &accounts{
		file:     file,
		upstream: fmt.Sprintf("http://127.0.0.1:%d/accounts/", cfg.Port),
		client: http.Client{
			Transport: &http.Transport{MaxIdleConnsPerHost: cfg.Concurrency, MaxConnsPerHost: cfg.Concurrency},
			Timeout:   5 * time.Second,
		},
	}
	if _, err := file.ReadAt(a.rates[:], 0); err != nil {
		file.Close()
		return nil, err
	}
	return a, nil
}

func (a *accounts) rate(ctx context.Context, route string, id int) (int, error) {
	switch route {
	case "effect":
		a.memoryReads.Add(1)
		return int(a.rates[id]), nil
	case "file":
		var data [1]byte
		if _, err := a.file.ReadAt(data[:], int64(id)); err != nil {
			return 0, err
		}
		a.fileReads.Add(1)
		return int(data[0]), nil
	case "upstream", "checkout":
		return a.remote(ctx, id)
	default:
		return (id*7 + 3) % 13, nil
	}
}

func (a *accounts) remote(ctx context.Context, id int) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.upstream+strconv.Itoa(id), nil)
	if err != nil {
		return 0, err
	}
	res, err := a.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		return 0, err
	}
	account := struct{ ID, Rate int }{-1, -1}
	if res.StatusCode != http.StatusOK || json.Unmarshal(body, &account) != nil || account.ID != id || account.Rate < 0 {
		return 0, fmt.Errorf("invalid upstream response for customer %d", id)
	}
	a.remoteReads.Add(1)
	return account.Rate, nil
}

// Take snapshots between batches, outside the HTTP handler.
func (a *accounts) audit() {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGUSR1)
	go func() {
		for range signals {
			var usage syscall.Rusage
			if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
				panic(err)
			}
			peak := usage.Maxrss
			if runtime.GOOS == "darwin" {
				peak /= 1024
			}
			user, system := usage.Utime.Nano()/1000, usage.Stime.Nano()/1000
			report := map[string]any{
				"reads":   map[string]uint64{"memory": a.memoryReads.Load(), "file": a.fileReads.Load(), "remote": a.remoteReads.Load()},
				"peakKiB": peak, "cpuUs": user + system,
				"userUs": user, "systemUs": system,
				"voluntarySwitches": usage.Nvcsw, "involuntarySwitches": usage.Nivcsw,
				"metrics": map[string]any{"gomaxprocs": runtime.GOMAXPROCS(0), "go": runtime.Version()},
			}
			data, err := json.Marshal(report)
			if err != nil {
				panic(err)
			}
			fmt.Printf("AUDIT %s\n", data)
		}
	}()
}
