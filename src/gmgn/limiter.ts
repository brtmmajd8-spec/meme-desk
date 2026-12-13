export class PlanLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanLimitError";
  }
}

/**
 * One shared leaky bucket for the account, matching GMGN's published plan buckets:
 * Free 5/5, Plus 20/20, Pro 50/50 (refill rate / capacity). Each call spends its route weight.
 * A route whose weight exceeds capacity can never be sent on that plan (swap weight 10 on Free).
 */
export class LeakyBucket {
  private tokens: number;
  private updatedAt: number;

  constructor(
    private readonly opts: {
      rate: number;
      capacity: number;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {
    this.tokens = opts.capacity;
    this.updatedAt = this.now();
  }

  get capacity(): number {
    return this.opts.capacity;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private async sleep(ms: number): Promise<void> {
    if (this.opts.sleep) return this.opts.sleep(ms);
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private refill(now: number): void {
    const elapsed = (now - this.updatedAt) / 1000;
    if (elapsed <= 0) return;
    this.tokens = Math.min(this.opts.capacity, this.tokens + elapsed * this.opts.rate);
    this.updatedAt = now;
  }

  canAfford(weight: number): boolean {
    return weight <= this.opts.capacity;
  }

  async acquire(weight: number): Promise<void> {
    if (!Number.isFinite(weight) || weight <= 0) return;
    if (weight > this.opts.capacity) {
      throw new PlanLimitError(
        `Route weight ${weight} exceeds plan capacity ${this.opts.capacity}. Upgrade the GMGN plan or skip this route.`,
      );
    }
    for (;;) {
      const now = this.now();
      this.refill(now);
      if (this.tokens >= weight) {
        this.tokens -= weight;
        return;
      }
      const waitMs = Math.max(1, Math.ceil(((weight - this.tokens) / this.opts.rate) * 1000));
      await this.sleep(waitMs);
    }
  }
}
