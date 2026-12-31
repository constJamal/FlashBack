/** Serialize all storage mutations; a rejected job does not poison the queue. */
export class OperationQueue {
  private tail: Promise<void> = Promise.resolve()

  run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  async drain(): Promise<void> { await this.tail }
}
