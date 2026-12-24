//! Task results are re-readable while their opaque handle is reachable.
//! Engines may retain or drop a handle on another thread. Only this table
//! owns the thread-local guest roots, and table keys are never reused.
use std::{
    collections::HashMap,
    rc::Rc,
    sync::{Arc, Weak},
};

#[derive(Clone, Debug)]
pub struct TaskId {
    pub(crate) group: u64,
    pub(crate) index: u64,
    lease: Arc<()>,
}

pub(super) struct Registry<T> {
    next: u64,
    sweep_at: usize,
    entries: HashMap<u64, (Weak<()>, Rc<T>)>,
}
impl<T> Registry<T> {
    pub fn new() -> Self {
        Self {
            next: 0,
            sweep_at: 32,
            entries: HashMap::new(),
        }
    }
    pub fn started(&self) -> bool {
        self.next != 0
    }
    pub fn insert(&mut self, group: u64, task: Rc<T>) -> TaskId {
        // Amortize scanning a large live set. Group teardown releases any
        // remainder without waiting for a Wasm collection.
        if self.entries.len() >= self.sweep_at {
            self.entries
                .retain(|_, (lease, _)| lease.strong_count() != 0);
            self.sweep_at = (self.entries.len() * 2).max(32);
        }
        let id = TaskId {
            group,
            index: self.next,
            lease: Arc::new(()),
        };
        self.next += 1;
        self.entries
            .insert(id.index, (Arc::downgrade(&id.lease), task));
        id
    }
    pub fn get(&self, id: &TaskId) -> Option<Rc<T>> {
        let (lease, task) = self.entries.get(&id.index)?;
        lease
            .ptr_eq(&Arc::downgrade(&id.lease))
            .then(|| task.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_reachable_handles_without_retaining_every_completed_result() {
        let mut table = Registry::new();
        let result = Rc::new(42);
        let first = table.insert(1, result.clone());
        let retained = first.clone();
        drop(first);
        for _ in 0..4096 {
            table.insert(1, result.clone());
        }
        assert_eq!(*table.get(&retained).unwrap(), 42);
        assert!(Rc::strong_count(&result) <= 33);
    }
}
