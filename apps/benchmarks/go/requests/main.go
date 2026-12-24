package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
)

type product struct{ price, stock int }
type receipt struct {
	Customer int `json:"customer"`
	Items    int `json:"items"`
	Subtotal int `json:"subtotal"`
	Discount int `json:"discount"`
	Tax      int `json:"tax"`
	Shipping int `json:"shipping"`
	Total    int `json:"total"`
}

// Pointers distinguish required fields from numeric zero, a valid customer,
// zone and SKU. Decode straight into the shape for each kind of POST.
type order struct {
	Customer *int32 `json:"customer"`
	Zone     *int32 `json:"zone"`
}

type line struct {
	SKU      *int32 `json:"sku"`
	Quantity *int32 `json:"quantity"`
}

type cart struct {
	order
	Lines []line `json:"lines"`
}

func main() {
	source, err := openAccounts(os.Args[1])
	if err != nil {
		panic(err)
	}
	defer source.file.Close()
	source.audit()

	products := make([]product, 512)
	for id := range products {
		products[id] = product{100 + (id*137)%4900, 2 + (id*13)%23}
	}
	mux := http.NewServeMux()
	for _, route := range []string{"local", "effect", "file", "upstream", "json", "cart", "checkout"} {
		post := route == "json" || route == "cart" || route == "checkout"
		pattern := "GET /" + route + "/{id}"
		if post {
			pattern = "POST /" + route
		}
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			var customer, zone int
			var lines []line
			if post {
				c, ok := readOrder(w, r, route != "json")
				if !ok {
					return
				}
				customer, zone, lines = int(*c.Customer), int(*c.Zone), c.Lines
			} else {
				id, e1 := strconv.Atoi(r.PathValue("id"))
				z, e2 := strconv.Atoi(r.URL.Query().Get("zone"))
				if e1 != nil || e2 != nil {
					failure(w, 400, "Bad request")
					return
				}
				customer, zone = id, z
			}
			if customer < 0 || customer >= len(source.rates) || zone < 0 || zone > 4 {
				send(w, 422, receipt{})
				return
			}
			rate, err := source.rate(r.Context(), route, customer)
			if err != nil {
				panic(err)
			}
			q, ok := price(products, customer, zone, rate, lines)
			if !ok {
				send(w, 422, receipt{})
				return
			}
			send(w, 200, q)
		})
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	fmt.Println("READY", listener.Addr().(*net.TCPAddr).Port)
	panic(http.Serve(listener, mux))
}

func readOrder(w http.ResponseWriter, r *http.Request, detailed bool) (cart, bool) {
	if media, _, _ := strings.Cut(r.Header.Get("Content-Type"), ";"); media != "application/json" {
		failure(w, 415, "Expected a JSON request body")
		return cart{}, false
	}
	var c cart
	var dst any = &c.order
	if detailed {
		dst = &c
	}
	if err := decode(http.MaxBytesReader(w, r.Body, 1<<20), dst); err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			failure(w, 413, "Request body exceeds the configured limit")
		} else {
			failure(w, 400, "Invalid JSON at $.body")
		}
		return cart{}, false
	}
	if c.Customer == nil || c.Zone == nil || (detailed && c.Lines == nil) {
		failure(w, 400, "Invalid order")
		return cart{}, false
	}
	for _, item := range c.Lines {
		if item.SKU == nil || item.Quantity == nil {
			failure(w, 400, "Invalid order")
			return cart{}, false
		}
	}
	return c, true
}

func decode(body io.Reader, dst any) error {
	d := json.NewDecoder(body)
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		return err
	}
	switch err := d.Decode(new(any)); err {
	case io.EOF:
		return nil
	case nil:
		return errors.New("unexpected second value")
	default:
		return err
	}
}

func price(products []product, id, zone, rate int, lines []line) (receipt, bool) {
	q := receipt{Customer: id}
	if lines == nil {
		for i := 0; i < 12; i++ {
			p := products[(id*31+i*47)%len(products)]
			count := min(1+(id+i*3)%8, p.stock)
			q.Items += count
			q.Subtotal += count * p.price
		}
	} else {
		if len(lines) == 0 || len(lines) > 64 {
			return receipt{}, false
		}
		for _, item := range lines {
			sku, quantity := int(*item.SKU), int(*item.Quantity)
			if sku < 0 || sku >= len(products) || quantity < 1 || quantity > 99 {
				return receipt{}, false
			}
			p := products[sku]
			count := min(quantity, p.stock)
			q.Items += count
			q.Subtotal += count * p.price
		}
	}
	q.Discount = q.Subtotal * rate / 100
	q.Tax = (q.Subtotal - q.Discount) * (5 + zone) / 100
	if q.Subtotal < 100000 {
		q.Shipping = 300 + zone*100
	}
	q.Total = q.Subtotal - q.Discount + q.Tax + q.Shipping
	return q, true
}

func failure(w http.ResponseWriter, status int, message string) {
	send(w, status, map[string]string{"error": message})
}

func send(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		panic(err)
	}
}
