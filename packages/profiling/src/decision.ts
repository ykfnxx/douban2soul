import { TypeSafeClient, choice, type Questions, type Usage } from "@typesafe-ai/sdk";

export interface Decision {
  answers: Record<string, string | number>;
  usage: Usage;
  model: string;
}
export type Ask = (state: string, questions: Questions) => Promise<Decision>;
export const unknownUsage = { input_tokens: null, output_tokens: null };

export function jevTransport(client = new TypeSafeClient()): Ask {
  // The official transport handles exponential backoff, Retry-After, and timeouts.
  return async (state, questions) => {
    const result = await client.systemOne({ state, questions });
    const answers = Object.fromEntries(Object.entries(result.answers).map(([key, answer]) => {
      if (answer.type === "choice") return [key, answer.choice];
      if (answer.type === "score") return [key, answer.score];
      if (answer.type === "noul") return [key, answer.noul];
      throw new Error("Unexpected Jev answer type");
    }));
    return { answers, usage: result.usage, model: result.model };
  };
}

export const mockTransport: Ask = async (_state, questions) => ({
  answers: Object.fromEntries(Object.entries(questions).map(([key, q]) => [key,
    q.type === "choice" ? ("unclear" in q.criteria ? "unclear" : Object.keys(q.criteria)[0]) : 0])),
  model: "offline-mock", usage: { input_tokens: 0, output_tokens: 0 },
});

export function choose(criterion: string, options: readonly string[]) {
  const criteria = Object.fromEntries([...new Set([...options, "unclear"])].map(option =>
    [option, option === "unclear" ? "Insufficient evidence or ambiguous" : option.replaceAll("_", " ")]));
  return choice(criterion + " Read the supplied Chinese material. Choose unclear when the evidence is insufficient.", criteria);
}

export class DecisionClient {
  private active = 0;
  private waiting: Array<() => void> = [];
  constructor(readonly mode: "live" | "mock", readonly model: string, private readonly transport: Ask,
    readonly concurrency = 4) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("Concurrency must be a positive integer");
  }

  async map<T, R>(rows: readonly T[], run: (row: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    let cursor = 0;
    let stopped = false;
    const worker = async () => {
      while (!stopped && cursor < rows.length) {
        const index = cursor++;
        try {
          results[index] = await run(rows[index]);
        } catch (error) {
          stopped = true;
          throw error;
        }
      }
    };
    const workers = await Promise.allSettled(Array.from({ length: Math.min(this.concurrency, rows.length) }, worker));
    for (const result of workers) if (result.status === "rejected") throw result.reason;
    return results;
  }

  async ask(state: unknown, questions: Questions): Promise<Decision> {
    if (this.active >= this.concurrency) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.active++;
    try {
      const result = await this.transport(JSON.stringify(state), questions);
      for (const [key, question] of Object.entries(questions)) {
        const value = result.answers[key];
        if (question.type === "choice" && typeof value === "string" && Object.hasOwn(question.criteria, value)) continue;
        if (typeof value === "number" && Number.isFinite(value) && value >= 0 &&
          ((question.type === "score" && value <= question.criteria.length - 1) || (question.type === "noul" && value <= 1))) continue;
        throw new Error("Invalid Jev response to question " + key);
      }
      return result;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
