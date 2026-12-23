"""Calculate an annual loss distribution for a synthetic insurance portfolio."""

import argparse
import json
import random
from array import array
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

DEFAULT_SCENARIOS = 16_000_000
WORKERS = 2
BATCH_SIZE = 100_000
# Each segment supplies a claim probability, lognormal severity scale in cents,
# and a deductible and per-claim limit in cents.
SEGMENTS = tuple(
    (0.18 + (i % 8) * 0.04, 100_000 + i * 7_500, 20_000 + (i % 4) * 10_000, 1_000_000 + i * 50_000)
    for i in range(24)
)


def simulate(count, seed, path):
    rng = random.Random(seed)
    with path.open("wb") as output:
        for offset in range(0, count, BATCH_SIZE):
            losses = array("Q")
            for _ in range(min(BATCH_SIZE, count - offset)):
                annual_loss = 0
                for probability, scale, deductible, limit in SEGMENTS:
                    if rng.random() < probability:
                        gross_loss = round(scale * rng.lognormvariate(0, 0.8))
                        annual_loss += min(max(gross_loss - deductible, 0), limit)
                losses.append(annual_loss)
            losses.tofile(output)


def rounded_mean(total, count):
    return (total + count // 2) // count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenarios", type=int, default=DEFAULT_SCENARIOS)
    parser.add_argument("--output-dir", type=Path, default=Path("/tmp/abuse-control"))
    args = parser.parse_args()
    if args.scenarios < WORKERS:
        parser.error(f"scenarios must be at least {WORKERS}")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    quotient, remainder = divmod(args.scenarios, WORKERS)
    counts = [quotient + (worker < remainder) for worker in range(WORKERS)]
    shards = [args.output_dir / f"losses-{worker}.bin" for worker in range(WORKERS)]
    with ProcessPoolExecutor(max_workers=WORKERS) as pool:
        jobs = [pool.submit(simulate, count, 20261207 + worker, shards[worker]) for worker, count in enumerate(counts)]
        for job in jobs:
            job.result()

    losses = array("Q")
    for count, shard in zip(counts, shards):
        with shard.open("rb") as source:
            losses.fromfile(source, count)
    ordered = sorted(losses)
    count = len(ordered)
    total = sum(ordered)
    tail_count = (count + 199) // 200
    result = {
        "scenarios": count,
        "risk_segments": len(SEGMENTS),
        "total_loss_cents": total,
        "mean_loss_cents": rounded_mean(total, count),
        "var_95_cents": ordered[(count * 95 + 99) // 100 - 1],
        "var_995_cents": ordered[(count * 995 + 999) // 1000 - 1],
        "expected_shortfall_995_cents": rounded_mean(sum(ordered[-tail_count:]), tail_count),
    }
    (args.output_dir / "result.json").write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
