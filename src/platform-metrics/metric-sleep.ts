/**
 * Waits `ms`. Its own module so a spec can replace it (`jest.mock`) and drive
 * the Horizon scan's pauses and retries without a clock.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
