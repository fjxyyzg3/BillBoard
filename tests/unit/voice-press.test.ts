import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoicePress, VOICE_CANCEL_DISTANCE_PX, VOICE_LONG_PRESS_MS } from "@/lib/voice/press";

afterEach(() => vi.useRealTimers());

function press() {
  const onLongPress = vi.fn();
  const onCancelChange = vi.fn();
  return { ...createVoicePress({ onLongPress, onCancelChange }), onLongPress, onCancelChange };
}

describe("voice press", () => {
  it("leaves a short press as ordinary navigation without starting recording", () => {
    vi.useFakeTimers();
    const gesture = press();
    expect(gesture.begin(1, 100)).toBe(true);
    vi.advanceTimersByTime(VOICE_LONG_PRESS_MS - 1);
    expect(gesture.end(1)).toBe("short");
    vi.runAllTimers();
    expect(gesture.onLongPress).not.toHaveBeenCalled();
  });

  it("records only after the hold threshold and does not submit until release", () => {
    vi.useFakeTimers();
    const gesture = press();
    gesture.begin(1, 100);
    vi.advanceTimersByTime(VOICE_LONG_PRESS_MS);
    expect(gesture.onLongPress).toHaveBeenCalledOnce();
    expect(gesture.end(2)).toBe("ignored");
    expect(gesture.end(1)).toBe("submit");
    expect(gesture.end(1)).toBe("ignored");
  });

  it("allows sliding up past the cancel threshold and ignores small upward drift", () => {
    vi.useFakeTimers();
    const gesture = press();
    expect(VOICE_CANCEL_DISTANCE_PX).toBeGreaterThanOrEqual(88);
    gesture.begin(1, 200);
    vi.advanceTimersByTime(VOICE_LONG_PRESS_MS);
    gesture.move(1, 200 - 60);
    expect(gesture.onCancelChange).not.toHaveBeenCalled();
    gesture.move(1, 200 - VOICE_CANCEL_DISTANCE_PX);
    expect(gesture.onCancelChange).toHaveBeenLastCalledWith(true);
    gesture.move(1, 200 - VOICE_CANCEL_DISTANCE_PX + 1);
    expect(gesture.onCancelChange).toHaveBeenLastCalledWith(false);
    expect(gesture.end(1)).toBe("submit");
    gesture.begin(1, 200);
    vi.advanceTimersByTime(VOICE_LONG_PRESS_MS);
    gesture.move(1, 200 - VOICE_CANCEL_DISTANCE_PX - 12);
    expect(gesture.end(1)).toBe("cancel");
  });

  it("ignores other pointers and cancels the timer when interrupted", () => {
    vi.useFakeTimers();
    const gesture = press();
    gesture.begin(1, 200);
    expect(gesture.begin(2, 200)).toBe(false);
    gesture.move(2, 100);
    gesture.cancel();
    vi.runAllTimers();
    expect(gesture.onLongPress).not.toHaveBeenCalled();
    expect(gesture.end(1)).toBe("ignored");
    expect(gesture.begin(2, 200)).toBe(true);
  });
});
