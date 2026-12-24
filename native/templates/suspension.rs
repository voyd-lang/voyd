// Each invocation owns a fresh component. One poll must finish or publish
// exactly one host request. No executor, host pointers or stack switching.
use std::cell::RefCell;
use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::task::{Context, Poll, Waker};

type Task<T> = Pin<Box<dyn Future<Output = Result<T, String>>>>;
thread_local! {
    static REQUEST: RefCell<Option<Request>> = const { RefCell::new(None) };
    static ANSWER: RefCell<Option<Answer>> = const { RefCell::new(None) };
}

async fn exchange(request: Request) -> Answer {
    assert!(
        REQUEST.replace(Some(request)).is_none(),
        "Concurrent host requests"
    );
    poll_fn(|_| match ANSWER.take() {
        Some(value) => Poll::Ready(value),
        None => Poll::Pending,
    })
    .await
}

fn advance<T>(
    slot: &'static std::thread::LocalKey<RefCell<Option<Task<T>>>>,
    mut task: Task<T>,
    request: impl FnOnce(Request) -> Result<T, String>,
) -> Result<T, String> {
    match task.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(result) => result,
        Poll::Pending => {
            let op = REQUEST
                .take()
                .ok_or("Provider suspended without a host request")?;
            let step = request(op)?;
            assert!(slot.replace(Some(task)).is_none(), "Overlapping invocation");
            Ok(step)
        }
    }
}
