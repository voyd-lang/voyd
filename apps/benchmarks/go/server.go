package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strconv"
)

type product struct {
	ID    int `json:"id"`
	Price int `json:"price"`
	Stock int `json:"stock"`
}

type quote struct {
	Items    int `json:"items"`
	Subtotal int `json:"subtotal"`
	Discount int `json:"discount"`
	Tax      int `json:"tax"`
	Shipping int `json:"shipping"`
	Total    int `json:"total"`
}

func send(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		panic(err)
	}
}

func serve() {
	catalog := make([]product, 512)
	for id := range catalog {
		catalog[id] = product{id, 100 + (id*137)%4900, 2 + (id*13)%23}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/products/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.Atoi(r.PathValue("id"))
		if err != nil || id < 0 || id >= len(catalog) {
			send(w, 404, product{ID: id})
			return
		}
		send(w, 200, catalog[id])
	})
	mux.HandleFunc("GET /api/quotes/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, e1 := strconv.Atoi(r.PathValue("id"))
		query := r.URL.Query()
		zone, e2 := strconv.Atoi(query.Get("zone"))
		member, e3 := strconv.ParseBool(query.Get("member"))
		if e1 != nil || e2 != nil || e3 != nil || zone < 0 || zone > 4 || id < 0 || id > 99999 {
			send(w, 422, quote{})
			return
		}
		q := quote{}
		for line := 0; line < 12; line++ {
			p := catalog[(id*31+line*47)%len(catalog)]
			qty := min(p.Stock, 1+(id+line*3)%8)
			q.Items += qty
			q.Subtotal += qty * p.Price
		}
		if member {
			q.Discount = q.Subtotal / 10
		}
		q.Tax = (q.Subtotal - q.Discount) * (5 + zone) / 100
		if q.Subtotal < 100000 {
			q.Shipping = 300 + zone*100
		}
		q.Total = q.Subtotal - q.Discount + q.Tax + q.Shipping
		send(w, 200, q)
	})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	fmt.Println("READY", listener.Addr().(*net.TCPAddr).Port)
	panic(http.Serve(listener, mux))
}
