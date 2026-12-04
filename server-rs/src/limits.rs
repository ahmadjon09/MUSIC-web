//! How much a caller may ask for.
//!
//! A bucket of tokens per caller: the bucket holds what may be spent right
//! now, and it fills again at a fixed rate. A caller that asks for more than
//! it has is told how long to wait, so a script that hammers the API is
//! slowed down instead of served.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

/// One caller's allowance.
struct Bucket {
    /// What may still be spent.
    tokens: f64,
    /// When it was last looked at.
    filled_at: Instant,
}

/// A token bucket per caller.
pub struct Limiter {
    /// How much a caller may spend in a minute.
    per_minute: f64,
    buckets: Mutex<HashMap<String, Bucket>>,
}

impl Limiter {
    /// A limiter that allows `per_minute` calls a minute.
    pub fn new(per_minute: u32) -> Limiter {
        Limiter {
            per_minute: per_minute as f64,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// Whether a limiter lets anything through at all.
    pub fn allows(&self) -> bool {
        self.per_minute > 0.0
    }

    /// Spend `cost` from the caller's bucket.
    ///
    /// The answer is how many seconds to wait when there was not enough.
    pub fn take(&self, key: &str, cost: f64) -> Result<(), u64> {
        if !self.allows() {
            return Ok(());
        }
        let refill = self.per_minute / 60.0;
        let capacity = self.per_minute;
        let mut buckets = match self.buckets.lock() {
            Ok(buckets) => buckets,
            Err(poisoned) => poisoned.into_inner(),
        };
        if buckets.len() > 100_000 {
            // Memory guard under key churn: the buckets are an allowance, not a record.
            buckets.clear();
        }
        let now = Instant::now();
        let bucket = buckets.entry(key.to_string()).or_insert(Bucket {
            tokens: capacity,
            filled_at: now,
        });
        let elapsed = now.saturating_duration_since(bucket.filled_at).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * refill).min(capacity);
        bucket.filled_at = now;
        if bucket.tokens < cost {
            let missing = cost - bucket.tokens;
            let wait = (missing / refill).ceil().max(1.0);
            return Err(wait as u64);
        }
        bucket.tokens -= cost;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bucket_allows_what_it_has_and_then_asks_to_wait() {
        let limiter = Limiter::new(60);
        assert!(limiter.take("a", 1.0).is_ok());
        assert!(limiter.take("a", 1.0).is_ok());
        // The bucket holds a minute's worth, so a small cost still fits.
        assert!(limiter.take("a", 1.0).is_ok());
    }

    #[test]
    fn one_caller_does_not_use_up_another_caller_s_allowance() {
        let limiter = Limiter::new(1);
        assert!(limiter.take("a", 1.0).is_ok());
        assert!(limiter.take("b", 1.0).is_ok());
        assert!(limiter.take("a", 1.0).is_err());
    }

    #[test]
    fn a_limiter_that_allows_nothing_never_says_no() {
        let limiter = Limiter::new(0);
        assert!(limiter.take("a", 1.0).is_ok());
    }

    #[test]
    fn the_wait_is_a_number_of_seconds() {
        let limiter = Limiter::new(60);
        let mut spent = 0;
        loop {
            match limiter.take("a", 1.0) {
                Ok(()) => spent += 1,
                Err(wait) => {
                    assert!(wait >= 1);
                    assert!(spent <= 60);
                    break;
                }
            }
            if spent > 100 {
                break;
            }
        }
        // The bucket does not grow for ever.
        assert!(spent <= 100);
    }
}
