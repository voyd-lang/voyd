package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

func number(s string) int {
	value, err := strconv.Atoi(s)
	if err != nil {
		panic(err)
	}
	return value
}

func main() {
	args := os.Args
	if args[1] == "server" {
		serve()
		return
	}
	width, height, frames := number(args[2]), number(args[3]), number(args[4])
	for i := 0; i < frames; i++ {
		start := time.Now()
		pixels := render(width, height, i%2)
		elapsed := time.Since(start)
		if err := os.WriteFile(filepath.Join(args[5], strconv.Itoa(i)+".rgb"), pixels, 0644); err != nil {
			panic(err)
		}
		fmt.Println(float64(elapsed) / 1e6)
	}
}
