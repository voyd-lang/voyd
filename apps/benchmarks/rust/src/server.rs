use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Serialize)]
struct Product {
    id: i32,
    price: i32,
    stock: i32,
}

#[derive(Deserialize)]
struct Options {
    zone: i32,
    member: bool,
}

#[derive(Default, Serialize)]
struct Quote {
    items: i32,
    subtotal: i32,
    discount: i32,
    tax: i32,
    shipping: i32,
    total: i32,
}

type Catalog = Arc<[Product]>;

fn main() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(serve());
}

async fn serve() {
    let catalog: Catalog = (0..512)
        .map(|id| Product {
            id,
            price: 100 + (id * 137) % 4900,
            stock: 2 + (id * 13) % 23,
        })
        .collect();
    let app = Router::new()
        .route("/api/products/{id}", get(product))
        .route("/api/quotes/{id}", get(quote))
        .with_state(catalog);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("READY {}", listener.local_addr().unwrap().port());
    axum::serve(listener, app).await.unwrap();
}

async fn product(
    State(catalog): State<Catalog>,
    Path(id): Path<i32>,
) -> (StatusCode, Json<Product>) {
    match catalog.get(id as usize) {
        Some(product) => (StatusCode::OK, Json(*product)),
        None => (
            StatusCode::NOT_FOUND,
            Json(Product {
                id,
                price: 0,
                stock: 0,
            }),
        ),
    }
}

async fn quote(
    State(catalog): State<Catalog>,
    Path(id): Path<i32>,
    Query(options): Query<Options>,
) -> (StatusCode, Json<Quote>) {
    let Options { zone, member } = options;
    if !(0..=4).contains(&zone) || !(0..=99999).contains(&id) {
        return (StatusCode::UNPROCESSABLE_ENTITY, Json(Quote::default()));
    }
    let mut q = Quote::default();
    for line in 0..12 {
        let sku = (id * 31 + line * 47) as usize % catalog.len();
        let product = catalog[sku];
        let qty = product.stock.min(1 + (id + line * 3) % 8);
        q.items += qty;
        q.subtotal += qty * product.price;
    }
    if member {
        q.discount = q.subtotal / 10;
    }
    q.tax = (q.subtotal - q.discount) * (5 + zone) / 100;
    if q.subtotal < 100000 {
        q.shipping = 300 + zone * 100;
    }
    q.total = q.subtotal - q.discount + q.tax + q.shipping;
    (StatusCode::OK, Json(q))
}
