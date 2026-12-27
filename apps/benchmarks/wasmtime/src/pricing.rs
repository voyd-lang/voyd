//! Native control for the benchmark's seven routes. The Wasmtime path only
//! shares wire types and account reads with this implementation.
use crate::http::Accounts;
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum Route {
    Local,
    Effect,
    File,
    Upstream,
    Json,
    Cart,
    Checkout,
}
impl Route {
    pub fn detailed(self) -> bool {
        matches!(self, Self::Cart | Self::Checkout)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Line {
    pub sku: i32,
    pub quantity: i32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Order {
    pub customer: i32,
    pub zone: i32,
    pub lines: Vec<Line>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Flat {
    customer: i32,
    zone: i32,
}
impl Order {
    pub fn parse(route: Route, bytes: &[u8]) -> serde_json::Result<Self> {
        // On unusual number spellings or duplicate fields use the
        // last occurrence and accept only integral, in-range JS numbers.
        Self::typed(route, bytes).or_else(|_| {
            let mut value: serde_json::Value = serde_json::from_slice(bytes)?;
            normalize(&mut value);
            Self::typed(route, &serde_json::to_vec(&value)?)
        })
    }
    fn typed(route: Route, bytes: &[u8]) -> serde_json::Result<Self> {
        if route.detailed() {
            return serde_json::from_slice(bytes);
        }
        let Flat { customer, zone } = serde_json::from_slice(bytes)?;
        Ok(Self {
            customer,
            zone,
            lines: vec![],
        })
    }
}

fn normalize(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Array(a) => a.iter_mut().for_each(normalize),
        serde_json::Value::Object(o) => o.values_mut().for_each(normalize),
        serde_json::Value::Number(n) => {
            if let Some(v) = n.as_f64()
                && f64::from(v as i32) == v
            {
                *value = (v as i32).into();
            }
        }
        _ => {}
    }
}

#[derive(Serialize, Default)]
pub struct Receipt {
    customer: i32,
    items: i32,
    subtotal: i32,
    discount: i32,
    tax: i32,
    shipping: i32,
    total: i32,
}
impl Receipt {
    pub fn from_lanes(
        [customer, items, subtotal, discount, tax, shipping, total]: [i32; 7],
    ) -> Self {
        Self {
            customer,
            items,
            subtotal,
            discount,
            tax,
            shipping,
            total,
        }
    }
}

pub struct Catalog([(i32, i32); 512]);
impl Catalog {
    pub fn new() -> Self {
        Self(std::array::from_fn(|i| {
            (100 + (i as i32 * 137) % 4900, 2 + (i as i32 * 13) % 23)
        }))
    }
    pub async fn price(
        &self,
        accounts: &Accounts,
        route: Route,
        order: Order,
    ) -> Result<(u16, Vec<u8>)> {
        let invalid = || Ok((422, serde_json::to_vec(&Receipt::default())?));
        let Order {
            customer,
            zone,
            lines,
        } = order;
        if !(0..4096).contains(&customer) || !(0..5).contains(&zone) {
            return invalid();
        }
        let rate = match route {
            Route::Local | Route::Json | Route::Cart => (customer * 7 + 3) % 13,
            Route::Effect => accounts.memory(customer),
            Route::File => accounts.file(customer).await?,
            Route::Upstream | Route::Checkout => accounts.remote(customer).await?,
        };
        let (mut items, mut subtotal) = (0, 0);
        if route.detailed() {
            if lines.is_empty() || lines.len() > 64 {
                return invalid();
            }
            for line in lines {
                let Some(&(price, stock)) = self.0.get(line.sku as usize) else {
                    return invalid();
                };
                if !(1..=99).contains(&line.quantity) {
                    return invalid();
                }
                let quantity = stock.min(line.quantity);
                items += quantity;
                subtotal += quantity * price;
            }
        } else {
            for i in 0..12 {
                let (price, stock) = self.0[((customer * 31 + i * 47) % 512) as usize];
                let quantity = stock.min(1 + (customer + i * 3) % 8);
                items += quantity;
                subtotal += quantity * price;
            }
        }
        let discount = subtotal * rate / 100;
        let tax = (subtotal - discount) * (5 + zone) / 100;
        let shipping = if subtotal >= 100000 {
            0
        } else {
            300 + zone * 100
        };
        let total = subtotal - discount + tax + shipping;
        Ok((
            200,
            serde_json::to_vec(&Receipt {
                customer,
                items,
                subtotal,
                discount,
                tax,
                shipping,
                total,
            })?,
        ))
    }
}
