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

// Link the optional accessor groups once. A minimal module may omit whole
// groups. When present, their function signatures must match exactly.
macro_rules! bindings {
    ($($name:ident : $symbol:literal, $args:ty => $result:ty;)+) => {
        pub struct Bindings {
            $(pub $name:Option<TypedFunc<$args,$result>>),+
        }
        impl Bindings {
            pub fn new(store:&mut Store<crate::adapters::State>,instance:Instance)->Result<Self>{
                Ok(Self{
                    $($name:instance.get_func(&mut *store,$symbol)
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
