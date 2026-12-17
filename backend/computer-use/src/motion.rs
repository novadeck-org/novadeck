//! Timed input on the desktop thread. All delays share one clock per action:
//! time spent sending events counts towards their schedule.
use crate::platform::{Result, Screen};
use serde::Serialize;
use std::time::{Duration, Instant};

pub type Point = (f64, f64);

pub fn millis(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.
}

/// Successful move deliveries on one action's clock, including both legs of a drag.
#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerStats {
    frames: u32,
    displacement: f64,
    min_interval_ms: f64,
    max_interval_ms: f64,
    mean_interval_ms: f64,
    endpoint_reached: bool,
    #[serde(skip)]
    last_event: Option<Instant>,
}

impl PointerStats {
    fn record(&mut self, now: Instant, from: Point, point: Point, target: Point) {
        if let Some(last) = self.last_event {
            let gap = millis(now - last);
            self.min_interval_ms = if self.frames == 1 {
                gap
            } else {
                self.min_interval_ms.min(gap)
            };
            self.max_interval_ms = self.max_interval_ms.max(gap);
            self.mean_interval_ms += (gap - self.mean_interval_ms) / f64::from(self.frames);
        }
        self.last_event = Some(now);
        self.frames += 1;
        self.displacement += (point.0 - from.0).hypot(point.1 - from.1);
        self.endpoint_reached = point == target;
    }
}

pub struct Pace {
    start: Instant,
    scale: f64,
    elapsed: u64,
    pointer: PointerStats,
}

impl Pace {
    // Reserve two seconds for delivery and later actions. Recalculate for each
    // input so even a batch of twenty long actions gradually speeds up.
    pub fn new(remaining_ms: u64, planned_ms: u64) -> Self {
        Self::with_budget(Self::budget(remaining_ms), planned_ms)
    }

    fn with_budget(budget: u64, planned_ms: u64) -> Self {
        Self {
            start: Instant::now(),
            scale: (budget as f64 / planned_ms.max(1) as f64).min(1.),
            elapsed: 0,
            pointer: PointerStats::default(),
        }
    }

    fn budget(remaining_ms: u64) -> u64 {
        remaining_ms.saturating_sub(2000) / 8
    }

    fn duration(&self, ms: u64) -> Duration {
        Duration::from_secs_f64(ms as f64 * self.scale / 1000.)
    }

    pub fn wait(&mut self, ms: u64) {
        self.wait_until(self.elapsed + ms);
    }

    fn wait_until(&mut self, ms: u64) {
        self.elapsed = ms;
        let delay = self.duration(ms).saturating_sub(self.start.elapsed());
        if !delay.is_zero() {
            std::thread::sleep(delay);
        }
    }
}

pub struct Glide {
    from: Point,
    to: Point,
    screen: Screen,
    pub ms: u64,
}

impl Glide {
    pub fn new(from: Option<Point>, to: Point, screen: Screen) -> Self {
        // The pointer can be on another monitor. Do not invent a starting
        // position inside the shared picture in that case.
        let from = from
            .filter(|&(x, y)| {
                (0. ..=f64::from(screen.width - 1)).contains(&x)
                    && (0. ..=f64::from(screen.height - 1)).contains(&y)
            })
            .unwrap_or(to);
        let distance = (to.0 - from.0).hypot(to.1 - from.1);
        let ms = if distance < 1. {
            0
        } else {
            (120. + 24. * distance.sqrt()).min(1100.) as u64
        };
        Self {
            from,
            to,
            screen,
            ms,
        }
    }

    pub fn target(&self) -> Point {
        self.to
    }

    fn point(&self, t: f64) -> Point {
        if t >= 1. {
            return self.to;
        }
        // Smootherstep starts and finishes at rest. Bend perpendicular to the
        // line, at most 32 pixels at the midpoint, without passing the target.
        let u = t * t * t * (10. + t * (6. * t - 15.));
        let (x, y) = self.from;
        let (dx, dy) = (self.to.0 - x, self.to.1 - y);
        let bend = 4. * u * (1. - u) * (32. / dx.hypot(dy)).min(0.055);
        (
            (x + dx * u - dy * bend).clamp(0., f64::from(self.screen.width - 1)),
            (y + dy * u + dx * bend).clamp(0., f64::from(self.screen.height - 1)),
        )
    }

    pub fn run(
        &self,
        pace: &mut Pace,
        dragging: bool,
        mut send: impl FnMut(Point) -> Result<()>,
    ) -> Result<PointerStats> {
        // Preserve the intermediate drag events needed for drag thresholds
        // and drop targets even when there is no time left for animation.
        let start = pace.elapsed;
        let duration = pace.duration(self.ms);
        let minimum = if dragging { 10 } else { 1 };
        let frames = (duration.as_millis() as u64 / 12).max(minimum);
        let mut frame = 0;
        let mut previous = self.from;
        while frame < frames {
            let next = frame + 1;
            pace.wait_until(start + self.ms * next / frames);
            // Skip overdue frames, but never skip across a whole drag.
            let last = (frame + frames / minimum).min(frames);
            frame = if next == last {
                next
            } else {
                let elapsed = pace.start.elapsed().saturating_sub(pace.duration(start));
                let due = elapsed.as_secs_f64() / duration.as_secs_f64() * frames as f64;
                (due as u64).clamp(next, last)
            };
            let point = self.point(frame as f64 / frames as f64);
            send(point)?;
            pace.pointer
                .record(Instant::now(), previous, point, self.to);
            previous = point;
        }
        pace.elapsed = start + self.ms;
        Ok(pace.pointer)
    }
}

/// Each interval between presses includes the time spent holding the key.
/// Adapters validate the whole string and send one stroke per character.
pub struct Typing {
    pace: Pace,
    strokes: std::vec::IntoIter<Stroke>,
}

struct Stroke {
    hold: u64,
    interval: u64,
}

impl Typing {
    pub fn new(text: &str, remaining_ms: u64) -> Self {
        // Ease into a run of letters and slow down at word and sentence
        // boundaries. Move a quarter of the way to the new tempo per key.
        // A punctuation pause starts after release, never lengthening a hold.
        let mut period = 210;
        let mut strokes: Vec<_> = text
            .chars()
            .map(|ch| {
                let (target, pause) = match ch {
                    '.' | '?' | '!' | '\n' => (240, 80),
                    ',' | ':' | ';' => (210, 45),
                    _ if ch.is_whitespace() => (200, 0),
                    _ => (120, 0),
                };
                let stroke = Stroke {
                    hold: 2 * period / 3,
                    interval: period + pause,
                };
                period = (3 * period + target) / 4;
                stroke
            })
            .collect();
        // The final key has no following pause.
        if let Some(last) = strokes.last_mut() {
            last.interval = last.hold;
        }
        let planned = strokes.iter().map(|s| s.interval).sum();
        // The runner already reserves later waits and text delivery. Its
        // delivery floor can overlap those reservations, so only spend
        // extra time on pacing when two delivery allowances still fit.
        let floor = 5_000 + 2 * text.encode_utf16().count() as u64;
        // A few strokes used to finish well under the ordinary budget.
        // At the delivery floor keep their old minimum schedule (54 ms
        // between presses and an 8 ms final hold) so repeated short inputs
        // don't eat into reserved waits.
        let short = 54 * strokes.len().saturating_sub(1) as u64 + 8;
        let budget = Pace::budget(remaining_ms)
            .min(short)
            .max(remaining_ms.saturating_sub(floor) / 3)
            .max(remaining_ms.saturating_sub(2 * floor));
        Self {
            pace: Pace::with_budget(budget, planned),
            strokes: strokes.into_iter(),
        }
    }

    pub fn hold(&self) {
        // A slow key-down consumes part of the hold. Adding a full hold
        // after every late delivery can exhaust the time for later actions.
        self.sleep_until(self.release_at());
    }

    fn release_at(&self) -> Duration {
        self.strokes
            .as_slice()
            .first()
            .map_or(Duration::ZERO, |stroke| {
                self.pace.duration(self.pace.elapsed + stroke.hold)
            })
    }

    pub fn pause(&mut self) {
        if let Some(stroke) = self.strokes.next() {
            self.pace.elapsed += stroke.interval;
            self.sleep_until(self.pace.duration(self.pace.elapsed));
        }
    }

    // Stop can arrive while a modifier and a letter are down. Return to
    // the adapter to release both, and skip the pause before the next key.
    fn sleep_until(&self, target: Duration) {
        while !crate::stopping() {
            let left = target.saturating_sub(self.pace.start.elapsed());
            if left.is_zero() {
                break;
            }
            std::thread::sleep(left.min(Duration::from_millis(5)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::Error;

    const SCREEN: Screen = Screen {
        width: 1920,
        height: 1080,
    };

    #[test]
    fn curved_paths_stay_on_screen_and_advance_to_the_exact_pixel() {
        let points = [
            (0., 0.),
            (1919., 0.),
            (0., 1079.),
            (1919., 1079.),
            (5., 985.),
            (904.25, 9.5),
        ];
        for from in points {
            for to in points {
                let glide = Glide::new(Some(from), to, SCREEN);
                assert_eq!(glide.point(0.), from);
                assert_eq!(glide.point(1.), to);
                let mut last = 0.;
                for frame in 1..=100 {
                    let (x, y) = glide.point(f64::from(frame) / 100.);
                    assert!((0.0..=1919.).contains(&x) && (0.0..=1079.).contains(&y));
                    let progress = (x - from.0) * (to.0 - from.0) + (y - from.1) * (to.1 - from.1);
                    assert!(progress >= last);
                    last = progress;
                }
            }
        }
        let path = Glide::new(Some((20., 50.)), (1820., 50.), SCREEN);
        assert!(path.point(0.5).1 > 50.);
        assert_eq!(path.ms, 1100);
        let duration = |x| Glide::new(Some((0., 0.)), (x, 0.), SCREEN).ms;
        assert_eq!(duration(0.5), 0);
        assert_eq!(duration(200.), 459);
        assert_eq!(duration(350.), 568);
        assert_eq!(duration(1000.), 878);
        assert!(path.point(0.1).0 < 50.);
    }

    #[test]
    fn no_invented_start_and_no_frames_after_an_error() {
        for from in [None, Some((-1., 10.)), Some((20., 1080.))] {
            let path = Glide::new(from, (100., 120.), SCREEN);
            assert_eq!(path.ms, 0);
            let mut sent = vec![];
            path.run(&mut Pace::new(18000, 0), false, |point| {
                sent.push(point);
                Ok(())
            })
            .unwrap();
            assert_eq!(sent, [(100., 120.)]);
        }
        let path = Glide::new(Some((0., 0.)), (1200., 700.), SCREEN);
        let mut calls = 0;
        let result = path.run(&mut Pace::new(0, path.ms), true, |_| {
            calls += 1;
            if calls == 3 {
                Err(Error::failed("stopped"))
            } else {
                Ok(())
            }
        });
        assert!(result.is_err());
        assert_eq!(calls, 3);
    }

    #[test]
    fn intervals_start_at_the_first_delivery_and_distance_follows_the_path() {
        let mut stats = PointerStats::default();
        let start = Instant::now();
        let target = (6., 0.);
        stats.record(start, (0., 0.), (3., 4.), target);
        assert_eq!(stats.mean_interval_ms, 0.);
        assert!(!stats.endpoint_reached);
        stats.record(start + Duration::from_millis(6), (3., 4.), (3., 0.), target);
        stats.record(start + Duration::from_millis(8), (3., 0.), target, target);
        assert_eq!(stats.frames, 3);
        assert_eq!(stats.displacement, 12.);
        assert_eq!(stats.min_interval_ms, 2.);
        assert_eq!(stats.max_interval_ms, 6.);
        assert_eq!(stats.mean_interval_ms, 4.);
        assert!(stats.endpoint_reached);
    }

    #[test]
    fn slow_delivery_skips_late_frames_but_preserves_a_drag_path() {
        let path = Glide::new(Some((0., 0.)), (1919., 1079.), SCREEN);
        for dragging in [false, true] {
            let mut pace = Pace::new(18_000, path.ms);
            pace.start -= Duration::from_millis(path.ms + 1);
            let mut sent = vec![];
            let stats = path
                .run(&mut pace, dragging, |point| {
                    sent.push(point);
                    Ok(())
                })
                .unwrap();
            assert_eq!(stats.frames as usize, sent.len());
            assert!(stats.endpoint_reached);
            assert_eq!(sent.last(), Some(&path.target()));
            if dragging {
                assert!((10..20).contains(&sent.len()));
            } else {
                assert_eq!(sent.len(), 1);
            }
        }
    }

    #[test]
    fn twenty_long_moves_fit_and_late_actions_have_no_pauses() {
        let path = Glide::new(Some((0., 0.)), (1919., 1079.), SCREEN);
        let mut left = 18_000;
        for _ in 0..20 {
            let time = Pace::new(left, path.ms).duration(path.ms).as_millis() as u64;
            assert!(time > 0 && time <= (left - 2000) / 8);
            left -= time;
        }
        assert!(left >= 2000);
        for remaining in [0, 1500, 2000] {
            let mut sent = vec![];
            path.run(&mut Pace::new(remaining, path.ms), false, |p| {
                sent.push(p);
                Ok(())
            })
            .unwrap();
            assert_eq!(sent, [path.target()]);
        }
    }

    #[test]
    fn prose_runs_at_about_seven_keys_per_second_when_time_allows() {
        let text = "Please check the letter, repeat it, and press Enter!";
        let typing = Typing::new(text, 18_000);
        let planned = typing.strokes.map(|s| s.interval).sum();
        let duration = typing.pace.duration(planned);
        assert_eq!(duration, Duration::from_millis(planned));
        let rate = text.chars().count() as f64 / duration.as_secs_f64();
        assert!((6.8..=7.2).contains(&rate));
    }

    #[test]
    fn a_later_wait_scales_the_sentence_including_its_final_hold() {
        let text = "Please check the letter, repeat it, and press Enter!";
        let mut typing = Typing::new(text, 18_000 - 900);
        assert_eq!(typing.strokes.len(), 52);
        typing.pace.start -= Duration::from_secs(18);
        let mut elapsed = Duration::ZERO;
        for ch in text.chars() {
            let hold = typing.release_at().saturating_sub(elapsed);
            assert!(hold >= Duration::from_millis(70));
            typing.pause();
            let next = typing.pace.duration(typing.pace.elapsed);
            assert!(next < Duration::from_millis(typing.pace.elapsed));
            if typing.strokes.len() == 0 {
                assert_eq!(ch, '!');
                assert!((elapsed + hold).abs_diff(next) <= Duration::from_nanos(1));
            } else {
                assert!(elapsed + hold < next);
            }
            elapsed = next;
        }
        assert_eq!(elapsed, Duration::from_millis(6892));
    }

    fn scheduled(typing: &Typing) -> Duration {
        let planned = typing.strokes.as_slice().iter().map(|s| s.interval).sum();
        typing.pace.duration(planned)
    }

    fn simulate_delivery(text: &str, remaining: u64, one_way_us: u64) -> u64 {
        let mut typing = Typing::new(text, remaining);
        typing.pace.start -= Duration::from_secs(18);
        let mut elapsed = Duration::ZERO;
        let delivery = Duration::from_micros(one_way_us);
        for _ in text.chars() {
            elapsed += delivery;
            elapsed = elapsed.max(typing.release_at());
            elapsed += delivery;
            typing.pause();
            elapsed = elapsed.max(typing.pace.duration(typing.pace.elapsed));
        }
        elapsed.as_millis() as u64 + 1
    }

    #[test]
    fn a_short_action_leaves_time_for_a_slow_shifted_burst_and_wait() {
        // The runner reserves the burst and wait, so the first action
        // gets its delivery floor. Charge 1.5 ms per shifted character.
        let mut left = 18_000 - simulate_delivery(&"A".repeat(52), 5104, 750);
        left -= simulate_delivery(&"A".repeat(8192), left, 750);
        assert!(left > 900, "only {left} ms left for the wait");
    }

    #[test]
    fn slow_delivery_consumes_the_hold_instead_of_adding_to_each_key() {
        let text = "A".repeat(500);
        let mut left = 18_000_u64;
        // Thirteen bursts at 1 ms per stroke, then three 3 s waits and 1.5 s.
        for later in (0..13).rev() {
            let remaining = left.saturating_sub(10_500 + later * 1000).max(6000);
            left -= simulate_delivery(&text, remaining, 500);
        }
        assert!(left > 10_500, "only {left} ms left for the waits");
    }

    #[test]
    fn twenty_actions_fit_with_delivery_overhead_and_reserved_waits() {
        for (count, length, waits, overhead) in [
            // Charge the full portal delivery estimate on top of pacing.
            (20, 72, 0, 144),
            (19, 72, 900, 144),
            // Four final waits (3 + 3 + 3 + 2 s) and 1 ms per request.
            (16, 52, 11_000, 1),
            // Even the ordinary pacing budget is too much for repeated
            // short inputs followed by five or six waits.
            (15, 3, 15_000, 1),
            (14, 1, 17_000, 1),
        ] {
            let text = "A".repeat(length);
            let floor = 5_000 + 2 * length as u64;
            let mut left = 18_000_u64;
            for later in (0..count).rev() {
                let reserved = waits + later * 2 * length as u64;
                let remaining = left.saturating_sub(reserved).max(floor).min(left);
                let typing = Typing::new(&text, remaining);
                let duration = scheduled(&typing);
                assert!(duration <= Duration::from_millis(remaining));
                left -= duration.as_millis() as u64 + overhead;
            }
            assert!(left > waits);
        }
    }

    #[test]
    fn typing_speeds_up_gradually_as_the_text_grows() {
        let hold = |n| Typing::new(&"a".repeat(n), 17_100).release_at();
        let mut previous = hold(1);
        for n in 2..=128 {
            let next = hold(n);
            assert!(next <= previous && previous - next < previous / 50);
            previous = next;
        }
        assert!(previous < hold(1));

        // The extra allowance meets the ordinary budget at 3500 UTF-16
        // units. The runner counts a pair as two units, even for one key.
        for (pairs, ms) in [(1749, 2001), (1750, 2000), (1751, 2000)] {
            let typing = Typing::new(&"🙂".repeat(pairs), 18_000);
            assert_eq!(scheduled(&typing), Duration::from_millis(ms));
        }
    }

    #[test]
    fn the_delivery_floor_does_not_buy_longer_pauses_at_the_expense_of_waits() {
        let text = "a".repeat(52);
        let mut left = 18_000_u64;
        for waits in (1..=5).rev() {
            let remaining = left.saturating_sub(3_000 * waits).max(5_104).min(left);
            let typing = Typing::new(&text, remaining);
            assert_eq!(
                scheduled(&typing),
                Duration::from_millis(Pace::budget(remaining))
            );
            left -= scheduled(&typing).as_millis() as u64 + 3_000;
        }
        assert!(left > 0);
    }

    #[test]
    fn typing_holds_and_pauses_share_the_batch_budget() {
        let text = "aĄc!";
        let remaining = 2_080;
        let mut typing = Typing::new(text, remaining);
        let budget = Duration::from_millis(10);
        let hold = typing.release_at();
        assert!(hold > Duration::ZERO && hold < budget);
        // Simulate each deadline without depending on the OS sleep resolution.
        typing.pace.start -= Duration::from_secs(1);
        let mut elapsed = Duration::ZERO;
        for _ in text.chars() {
            elapsed = elapsed.max(typing.release_at());
            typing.pause();
            let next = typing.pace.duration(typing.pace.elapsed);
            elapsed = elapsed.max(next);
        }
        assert_eq!(elapsed, budget);
        assert!(typing.release_at() <= budget);
        assert!(elapsed + Duration::from_millis(900) < Duration::from_millis(remaining));
        for (remaining, ms) in [(18_000, 140), (2_040, 5), (2_000, 0), (0, 0)] {
            let single = Typing::new("a", remaining);
            assert_eq!(single.release_at(), Duration::from_millis(ms));
        }
    }

    #[test]
    fn holds_and_intervals_ease_into_a_run_and_recover_after_punctuation() {
        let strokes: Vec<_> = Typing::new("Łaaaaa,bbb.aa", 18000).strokes.collect();
        assert_eq!(strokes.len(), 13);
        for stroke in &strokes[..6] {
            assert_eq!(stroke.hold, 2 * stroke.interval / 3);
        }
        for pair in strokes[..6].windows(2) {
            assert!(pair[0].hold > pair[1].hold);
            assert!(pair[0].interval > pair[1].interval);
        }
        assert!(strokes[6].interval > strokes[5].interval);
        assert!(strokes[7].hold > strokes[6].hold);
        assert!(strokes[7].interval > strokes[8].interval);
        assert!(strokes[10].interval > strokes[6].interval);
        assert!(strokes[11].hold > strokes[10].hold);
    }

    #[test]
    fn maximum_length_text_keeps_the_ordinary_budget() {
        let text = "a".repeat(8192);
        let typing = Typing::new(&text, 18000);
        assert_eq!(typing.strokes.len(), 8192);
        assert_eq!(
            typing
                .pace
                .duration(typing.strokes.map(|s| s.interval).sum()),
            Duration::from_secs(2)
        );
    }
}
