//! Whether the computer runs on its battery.

#[cfg(target_os = "macos")]
pub fn on_battery() -> bool {
    /// `kIOPSTimeRemainingUnlimited`: an unlimited power source is connected.
    const UNLIMITED: f64 = -2.0;
    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPSGetTimeRemainingEstimate() -> f64;
    }
    // SAFETY: the function takes nothing and returns a number.
    unsafe { IOPSGetTimeRemainingEstimate() != UNLIMITED }
}

/// Only macOS has background work that asks.
#[cfg(not(target_os = "macos"))]
pub fn on_battery() -> bool {
    false
}
