use anyhow::{Context, Result};
use voyd_abi::Metadata;
use wasmtime::{EqRef, ExternRef, Instance, Rooted, Store, StoreContextMut, TypedFunc};

pub type Local = Option<Rooted<EqRef>>;
type HostRef = Option<Rooted<ExternRef>>;

/// Every guest entry has its own stack of temporary GC roots. References
/// escaping this scope must be explicitly promoted to OwnedRooted.
pub struct Turn<'a> {
    pub owner: &'a std::rc::Rc<()>,
    pub roots: StoreContextMut<'a, crate::adapters::State>,
    pub api: &'a Bindings,
    pub meta: &'a Metadata,
    pub instance: Instance,
}

// An older compiler could give a quoted public entry the same Wasm name
// as a newer optional accessor. New compilers alias the public entry.
fn is_public_entry(meta: &Metadata, name: &str) -> bool {
    meta.exports
        .get(name)
        .is_some_and(|entry| entry.wasm_name.as_deref().unwrap_or(name) == name)
}

// Link the optional accessor groups once. A minimal module may omit whole
// groups. When present, their function signatures must match exactly.
macro_rules! bindings {
    ($($name:ident : $symbol:literal, $args:ty => $result:ty;)+) => {
        pub struct Bindings {
            $(pub $name:Option<TypedFunc<$args,$result>>),+
        }
        impl Bindings {
            pub fn new(store:&mut Store<crate::adapters::State>,instance:Instance,meta:&Metadata)->Result<Self>{
                Ok(Self{
                    $($name:instance.get_func(&mut *store,$symbol)
                        .filter(|_| !is_public_entry(meta,$symbol))
                        .map(|f| f.typed::<$args,$result>(&*store))
                        .transpose().map_err(anyhow::Error::from).with_context(||concat!("Invalid signature for ",$symbol))?),+
                })
            }
        }
        #[allow(dead_code)]
        impl Turn<'_> {
            $(pub fn $name(&mut self,params:$args)->Result<$result>{
                let f=self.api.$name.as_ref().context(concat!("Missing Voyd export ",$symbol))?;
                Ok(f.call(&mut self.roots,params)?)
            })+
        }
    }
}
include!("generated.rs");
