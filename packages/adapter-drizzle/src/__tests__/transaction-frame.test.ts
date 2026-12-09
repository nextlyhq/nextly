/**
 * The base adapter's transaction frames: how an outermost transaction and the
 * parts joined to it open and close, which held effects survive a rollback,
 * and when held effects are handed back.
 *
 * The adapter here runs no SQL. Its steps record the statements a dialect
 * would run, so each test can say which statements ran and in what order.
 */

import { AsyncResource } from "node:async_hooks";

import { describe, expect, it } from "vitest";

import { DrizzleAdapter } from "../adapter";
import type { TransactionFrame } from "../transaction-frame";
import type {
  DatabaseCapabilities,
  SupportedDialect,
  TransactionContext,
  TransactionOptions,
} from "../types";

/** The work in these tests never queries, so it is handed an empty context. */
const CONTEXT = {} as TransactionContext;

/** An adapter whose transactions go through the base's frames and record their statements. */
class FrameAdapter extends DrizzleAdapter {
  readonly dialect: SupportedDialect = "sqlite";
  readonly statements: string[] = [];

  async connect(): Promise<void> {}

  async disconnect(): Promise<void> {}

  async executeQuery<T = unknown>(): Promise<T[]> {
    return [];
  }

  async transaction<T>(
    work: (tx: TransactionContext) => Promise<T>,
    options?: TransactionOptions
  ): Promise<T> {
    const frame = this.beginTransactionCall();
    if (frame) {
      return this.runJoined(
        frame,
        depth => frame.join.adapter(depth),
        work,
        options
      );
    }
    const settled = await this.settleOutermost(
      {
        ...this.steps("BEGIN", "COMMIT", "ROLLBACK"),
        join: {
          adapter: depth =>
            this.flatJoin
              ? { ...this.steps("", "", ""), dooms: () => true, flat: true }
              : this.steps(
                  `SAVEPOINT ${depth}`,
                  `RELEASE ${depth}`,
                  `ROLLBACK TO ${depth}`
                ),
        },
      },
      work,
      options
    );
    await this.runHeldEffects(settled.effects);
    if (settled.committed) return settled.result;
    throw settled.error;
  }

  /** Join flat, as MySQL does: no savepoint, and a part's failure dooms the transaction. */
  flatJoin = false;

  /** Make COMMIT, or ROLLBACK, fail. */
  failCommit = false;
  failRollback = false;

  /** What the adapter logged as a held effect's failure. */
  readonly logged: Error[] = [];

  protected override logHeldEffectFailure(failure: Error): void {
    this.logged.push(failure);
  }

  /** An outermost transaction through `runOutermost`, the contract a dialect may call. */
  outermost<T>(work: () => Promise<T>) {
    return this.runOutermost(
      { ...this.steps("BEGIN", "COMMIT", "ROLLBACK") },
      work
    );
  }

  /** A transaction through the base's attempt loop, as the dialects run theirs. */
  throughBase<T>(work: () => Promise<T>, options?: TransactionOptions) {
    return this.openOrJoin(work, options, {
      run: () =>
        this.settleOutermost(
          {
            ...this.steps("BEGIN", "COMMIT", "ROLLBACK"),
            join: { adapter: () => this.steps("", "", "") },
          },
          work,
          options
        ),
      retryable: () => false,
      describe: () => ({ label: "an error", detail: {} }),
      logger: undefined,
    });
  }

  /** The frame a call made here would join. */
  frame(): TransactionFrame | undefined {
    return this.joinableFrame();
  }

  /** Hold `effect` as a dialect's `afterCommit` does. */
  hold(effect: () => unknown): Promise<void> {
    return this.holdEffect(effect);
  }

  /** A transaction context's savepoint methods, recording their statements. */
  savepoints() {
    return this.contextSavepointMethods(statement => {
      this.statements.push(statement);
    });
  }

  getCapabilities(): DatabaseCapabilities {
    return {
      dialect: "sqlite",
      supportsJsonb: false,
      supportsJson: true,
      supportsArrays: false,
      supportsGeneratedColumns: true,
      supportsFts: false,
      supportsIlike: false,
      supportsReturning: true,
      supportsSavepoints: true,
      supportsOnConflict: true,
      maxParamsPerQuery: 999,
      maxIdentifierLength: 64,
    };
  }

  getDrizzle<T = unknown>(): T {
    throw new Error("These tests run no Drizzle queries.");
  }

  /** Steps that record their statements; a flat join's send none. */
  private steps(begin: string, commit: string, rollback: string) {
    const record = (statement: string) => {
      if (statement !== "") this.statements.push(statement);
    };
    return {
      context: CONTEXT,
      begin: () => record(begin),
      commit: () => {
        if (commit === "COMMIT" && this.failCommit) {
          throw new Error("COMMIT failed, its outcome unknown");
        }
        record(commit);
      },
      rollback: () => {
        if (rollback === "ROLLBACK" && this.failRollback) {
          throw new Error("ROLLBACK failed");
        }
        record(rollback);
      },
    };
  }
}

describe("transaction frames", () => {
  it("opens a frame per transaction and per joined part, and closes each as it settles", async () => {
    const adapter = new FrameAdapter();
    expect(adapter.frame()).toBeUndefined();
    let outer: TransactionFrame | undefined;
    let inner: TransactionFrame | undefined;
    let openInPart: TransactionFrame[] = [];
    let openAfterPart: TransactionFrame[] = [];
    let openInFlow = false;

    await adapter.transaction(async () => {
      outer = adapter.frame();
      openInFlow = adapter.transactionOpenInFlow();
      await adapter.transaction(async () => {
        inner = adapter.frame();
        openInPart = [...(inner?.open ?? [])];
      });
      openAfterPart = [...(outer?.open ?? [])];
    });

    expect(openInFlow).toBe(true);
    expect(outer).toMatchObject({ depth: 0, finished: true, active: false });
    expect(outer?.parent).toBeUndefined();
    expect(inner).toMatchObject({ depth: 1, active: false, rolledBack: false });
    expect(inner?.parent).toBe(outer);
    expect(openInPart).toHaveLength(2);
    expect(openInPart[0]).toBe(outer);
    expect(openInPart[1]).toBe(inner);
    expect(openAfterPart).toHaveLength(1);
    expect(openAfterPart[0]).toBe(outer);
    expect(outer?.open).toHaveLength(0);
    expect(adapter.statements).toEqual([
      "BEGIN",
      "SAVEPOINT 1",
      "RELEASE 1",
      "COMMIT",
    ]);
    expect(adapter.transactionOpenInFlow()).toBe(false);
    expect(adapter.frame()).toBeUndefined();
  });

  it("drops the effects a rolled-back part held and keeps the others", async () => {
    const adapter = new FrameAdapter();
    const ran: string[] = [];

    await adapter.transaction(async () => {
      await adapter.hold(() => ran.push("before the part"));
      await adapter
        .transaction(async () => {
          await adapter.hold(() => ran.push("in the rolled-back part"));
          throw new Error("undo this part");
        })
        .catch(() => undefined);
      await adapter.hold(() => ran.push("after the part"));
    });

    expect(ran).toEqual(["before the part", "after the part"]);
    expect(adapter.statements).toEqual([
      "BEGIN",
      "SAVEPOINT 1",
      "ROLLBACK TO 1",
      "COMMIT",
    ]);
  });

  it("drops the effects of a part that released inside one that rolled back", async () => {
    const adapter = new FrameAdapter();
    const ran: string[] = [];

    await adapter.transaction(async () => {
      await adapter
        .transaction(async () => {
          await adapter.transaction(async () => {
            await adapter.hold(() => ran.push("in the released part"));
          });
          throw new Error("undo the part around it");
        })
        .catch(() => undefined);
    });

    expect(ran).toEqual([]);
    expect(adapter.statements).toEqual([
      "BEGIN",
      "SAVEPOINT 1",
      "SAVEPOINT 2",
      "RELEASE 2",
      "ROLLBACK TO 1",
      "COMMIT",
    ]);
  });

  it("hands a part's held effects back only once the outermost transaction commits", async () => {
    const adapter = new FrameAdapter();
    const ran: string[] = [];
    let ranBeforeCommit: string[] = [];
    let openWhenRun: boolean | undefined;

    await adapter.transaction(async () => {
      await adapter.transaction(async () => {
        await adapter.hold(() => {
          ran.push("from the part");
          openWhenRun = adapter.transactionOpenInFlow();
        });
      });
      ranBeforeCommit = [...ran];
    });

    expect(ranBeforeCommit).toEqual([]);
    expect(ran).toEqual(["from the part"]);
    expect(openWhenRun).toBe(false);
  });

  it("drops an effect announced from a rolled-back transaction's context until that context writes again", async () => {
    const adapter = new FrameAdapter();
    const ran: string[] = [];
    let announce: (label: string) => Promise<void> = async () => undefined;
    let write: () => Promise<void> = async () => undefined;

    await adapter
      .transaction(async () => {
        announce = AsyncResource.bind((label: string) =>
          adapter.hold(() => ran.push(label))
        );
        write = AsyncResource.bind(() => adapter.transaction(async () => {}));
        throw new Error("roll the transaction back");
      })
      .catch(() => undefined);

    await announce("describes the undone write");
    await write();
    await announce("describes the later write");

    expect(ran).toEqual(["describes the later write"]);
  });

  it("runs the parts joined to one frame one at a time, in call order", async () => {
    const adapter = new FrameAdapter();
    let releaseFirst: () => void = () => undefined;
    let beforeRelease: string[] = [];

    await adapter.transaction(async () => {
      const gate = new Promise<void>(resolve => {
        releaseFirst = resolve;
      });
      const first = adapter.transaction(async () => {
        adapter.statements.push("first part works");
        await gate;
      });
      const second = adapter.transaction(async () => {
        adapter.statements.push("second part works");
      });
      await new Promise(resolve => setImmediate(resolve));
      beforeRelease = [...adapter.statements];
      releaseFirst();
      await Promise.all([first, second]);
    });

    expect(beforeRelease).toEqual(["BEGIN", "SAVEPOINT 1", "first part works"]);
    expect(adapter.statements).toEqual([
      "BEGIN",
      "SAVEPOINT 1",
      "first part works",
      "RELEASE 1",
      "SAVEPOINT 1",
      "second part works",
      "RELEASE 1",
      "COMMIT",
    ]);
  });

  it("fails the whole transaction when a flat part fails, though the outer caught it", async () => {
    const adapter = new FrameAdapter();
    adapter.flatJoin = true;
    const refusal = new Error("the part refuses");
    let later: unknown;

    const outcome = await adapter
      .transaction(async () => {
        await adapter
          .transaction(async () => {
            throw refusal;
          })
          .catch(() => undefined);
        later = await adapter
          .transaction(async () => "ran")
          .catch((error: unknown) => error);
      })
      .then(
        () => "committed",
        (error: unknown) => error
      );

    expect(outcome).toBe(refusal);
    expect(later).toBe(refusal);
    expect(adapter.statements).toEqual(["BEGIN", "ROLLBACK"]);
  });

  it("runs rollback effects once the outermost transaction rolls back, and drops them when it commits", async () => {
    const adapter = new FrameAdapter();
    const ran: string[] = [];

    await adapter.transaction(async () => {
      await adapter.afterRollback(() =>
        ran.push("from a committed transaction")
      );
      await adapter
        .transaction(async () => {
          await adapter.afterRollback(() =>
            ran.push("from a rolled-back part")
          );
          throw new Error("undo the part");
        })
        .catch(() => undefined);
    });
    let ranBeforeRollback: string[] = [];
    await adapter
      .transaction(async () => {
        await adapter.transaction(async () => {
          await adapter.afterRollback(() => ran.push("from a part"));
        });
        await adapter.afterRollback(() => ran.push("from the outer"));
        ranBeforeRollback = [...ran];
        throw new Error("undo everything");
      })
      .catch(() => undefined);

    expect(ranBeforeRollback).toEqual([]);
    expect(ran).toEqual(["from a part", "from the outer"]);
  });

  it("drops what a rolled-back context savepoint held for the commit, and keeps the rest", async () => {
    const adapter = new FrameAdapter();
    const tx = adapter.savepoints();
    const ran: string[] = [];
    let undoneBeforeRollback: boolean | undefined;
    let undoneAfterRollback: boolean | undefined;

    await adapter.transaction(async () => {
      await adapter.afterCommit(() => ran.push("before the savepoint"));
      const inFlow = adapter.transactionInFlow();
      await tx.savepoint("item_1");
      await adapter.afterCommit(() => ran.push("from the undone item"));
      await tx.savepoint("inner");
      await adapter.afterCommit(() => ran.push("from inside the undone item"));
      undoneBeforeRollback = inFlow?.undone();
      await tx.rollbackToSavepoint("item_1");
      undoneAfterRollback = inFlow?.undone();
      await tx.releaseSavepoint("item_1");
      await tx.savepoint("item_2");
      await adapter.afterCommit(() => ran.push("from the kept item"));
      await tx.releaseSavepoint("item_2");
    });

    expect(ran).toEqual(["before the savepoint", "from the kept item"]);
    expect([undoneBeforeRollback, undoneAfterRollback]).toEqual([false, true]);
    expect(adapter.statements).toEqual([
      "BEGIN",
      'SAVEPOINT "item_1"',
      'SAVEPOINT "inner"',
      'ROLLBACK TO SAVEPOINT "item_1"',
      'RELEASE SAVEPOINT "item_1"',
      'SAVEPOINT "item_2"',
      'RELEASE SAVEPOINT "item_2"',
      "COMMIT",
    ]);
  });

  it("runs a rolled-back context savepoint's rollback effects once the outermost transaction ends, committed or not", async () => {
    const adapter = new FrameAdapter();
    const tx = adapter.savepoints();
    const ran: string[] = [];

    await adapter.transaction(async () => {
      await tx.savepoint("item_1");
      await adapter.afterRollback(() => ran.push("undone under a commit"));
      await tx.rollbackToSavepoint("item_1");
      await tx.releaseSavepoint("item_1");
      await tx.savepoint("item_2");
      await adapter.afterRollback(() =>
        ran.push("kept, so dropped by the commit")
      );
      await tx.releaseSavepoint("item_2");
    });
    await adapter
      .transaction(async () => {
        await tx.savepoint("item_1");
        await adapter.afterRollback(() => ran.push("undone under a rollback"));
        await tx.rollbackToSavepoint("item_1");
        await tx.releaseSavepoint("item_1");
        await adapter.afterRollback(() => ran.push("the outer's own"));
        throw new Error("undo everything");
      })
      .catch(() => undefined);

    expect(ran).toEqual([
      "undone under a commit",
      "undone under a rollback",
      "the outer's own",
    ]);
  });

  it("runs the outer's own rollback effects and an undone savepoint part's in the order they were registered", async () => {
    const adapter = new FrameAdapter();
    const tx = adapter.savepoints();
    const ran: string[] = [];

    await adapter
      .transaction(async () => {
        await adapter.afterRollback(() => ran.push("A, before the savepoint"));
        await tx.savepoint("item_1");
        await adapter.afterRollback(() => ran.push("B, in the undone item"));
        await tx.rollbackToSavepoint("item_1");
        await tx.releaseSavepoint("item_1");
        await adapter.afterRollback(() => ran.push("C, after it"));
        throw new Error("undo everything");
      })
      .catch(() => undefined);

    expect(ran).toEqual([
      "A, before the savepoint",
      "B, in the undone item",
      "C, after it",
    ]);
  });

  it("only sends the statements of a context savepoint used outside any transaction", async () => {
    const adapter = new FrameAdapter();
    const tx = adapter.savepoints();
    const ran: string[] = [];

    await tx.savepoint("loose");
    await tx.rollbackToSavepoint("loose");
    await tx.releaseSavepoint("loose");
    await adapter.afterCommit(() => ran.push("runs now"));

    expect(ran).toEqual(["runs now"]);
    expect(adapter.statements).toEqual([
      'SAVEPOINT "loose"',
      'ROLLBACK TO SAVEPOINT "loose"',
      'RELEASE SAVEPOINT "loose"',
    ]);
  });

  it("keeps runOutermost's contract: resolves with the result and held effects, rejects with the work's error", async () => {
    const adapter = new FrameAdapter();
    const refusal = new Error("the work refuses");

    const committed = await adapter.outermost(async () => {
      await adapter.hold(() => undefined);
      return "done";
    });
    const rejected = await adapter
      .outermost(async () => {
        throw refusal;
      })
      .catch((error: unknown) => error);

    expect(committed.result).toBe("done");
    expect(committed.effects).toHaveLength(1);
    expect(rejected).toBe(refusal);
  });

  it("drops rollback effects, and says so, when the ROLLBACK cannot be confirmed", async () => {
    const adapter = new FrameAdapter();
    adapter.failCommit = true;
    adapter.failRollback = true;
    const ran: string[] = [];

    await adapter
      .transaction(async () => {
        await adapter.afterRollback(() => ran.push("compensation"));
      })
      .catch(() => undefined);

    expect(ran).toEqual([]);
    expect(adapter.logged.map(failure => failure.message)).toEqual([
      expect.stringContaining("outcome is unknown"),
    ]);
  });

  it("still runs an attempt's rollback effects when retryWhen throws, then rethrows", async () => {
    const adapter = new FrameAdapter();
    const ran: string[] = [];
    const question = new Error("retryWhen could not decide");

    const outcome = await adapter
      .throughBase(
        async () => {
          await adapter.afterRollback(() => ran.push("compensation"));
          throw new Error("the attempt fails");
        },
        {
          retryCount: 1,
          retryWhen: () => {
            throw question;
          },
        }
      )
      .catch((error: unknown) => error);

    expect(outcome).toBe(question);
    expect(ran).toEqual(["compensation"]);
  });
});

describe("whether a write made where it was asked was undone (madeHereUndone)", () => {
  /** The open transaction as the calling flow sees it now; fails the test outside one. */
  function asked(adapter: FrameAdapter) {
    const inFlow = adapter.transactionInFlow();
    if (inFlow === undefined) throw new Error("asked outside a transaction");
    return inFlow;
  }

  it("is undone when the part it was made in rolls back", async () => {
    const adapter = new FrameAdapter();
    let undone: boolean | undefined;
    await adapter.transaction(async () => {
      let inFlow: ReturnType<typeof asked> | undefined;
      await adapter
        .transaction(async () => {
          inFlow = asked(adapter);
          throw new Error("the part refuses");
        })
        .catch(() => undefined);
      undone = inFlow?.madeHereUndone();
    });
    expect(undone).toBe(true);
  });

  it("is undone when a part around the one it was made in rolls back", async () => {
    const adapter = new FrameAdapter();
    let undone: boolean | undefined;
    await adapter.transaction(async () => {
      let inFlow: ReturnType<typeof asked> | undefined;
      await adapter
        .transaction(async () => {
          // Released into the part around it, which then rolls back.
          await adapter.transaction(async () => {
            inFlow = asked(adapter);
          });
          throw new Error("the enclosing part refuses");
        })
        .catch(() => undefined);
      undone = inFlow?.madeHereUndone();
    });
    expect(undone).toBe(true);
  });

  it("stands when only a sibling part rolls back, though the transaction counts a rollback", async () => {
    const adapter = new FrameAdapter();
    let undone: boolean | undefined;
    let anyUndone: boolean | undefined;
    await adapter.transaction(async () => {
      let inFlow: ReturnType<typeof asked> | undefined;
      await adapter.transaction(async () => {
        inFlow = asked(adapter);
      });
      await adapter
        .transaction(async () => {
          throw new Error("the sibling refuses");
        })
        .catch(() => undefined);
      undone = inFlow?.madeHereUndone();
      anyUndone = inFlow?.undone();
    });
    expect(anyUndone).toBe(true);
    expect(undone).toBe(false);
  });

  it.each([
    ["rolls back", true],
    ["releases", false],
  ])(
    "is undone when made while a part it is not in is open on the connection, whether that part then %s",
    async (_ending, partThrows) => {
      const adapter = new FrameAdapter();
      let undone: boolean | undefined;
      await adapter.transaction(async () => {
        let open!: () => void;
        const opened = new Promise<void>(resolve => {
          open = resolve;
        });
        let end!: () => void;
        const gate = new Promise<void>(resolve => {
          end = resolve;
        });
        // A part another branch of the work holds open, not awaited here.
        const beside = adapter
          .transaction(async () => {
            open();
            await gate;
            if (partThrows) throw new Error("the part refuses");
          })
          .catch(() => undefined);
        await opened;
        // Made from the transaction's own level, it lands inside that part.
        const inFlow = asked(adapter);
        end();
        await beside;
        undone = inFlow.madeHereUndone();
      });
      expect(undone).toBe(true);
    }
  );

  it("stands when a part beside it opens only after it, and rolls back", async () => {
    const adapter = new FrameAdapter();
    let undone: boolean | undefined;
    await adapter.transaction(async () => {
      const inFlow = asked(adapter);
      let open!: () => void;
      const opened = new Promise<void>(resolve => {
        open = resolve;
      });
      const beside = adapter
        .transaction(async () => {
          open();
          throw new Error("the part refuses");
        })
        .catch(() => undefined);
      await opened;
      await beside;
      undone = inFlow.madeHereUndone();
    });
    expect(undone).toBe(false);
  });

  it("is undone by the context's rollback to a savepoint set before it", async () => {
    const adapter = new FrameAdapter();
    const tx = adapter.savepoints();
    let undone: boolean | undefined;
    await adapter.transaction(async () => {
      await tx.savepoint("before");
      const inFlow = asked(adapter);
      await tx.rollbackToSavepoint("before");
      undone = inFlow.madeHereUndone();
    });
    expect(undone).toBe(true);
  });

  it("stands after the context's rollback to a savepoint set after it, though the transaction counts a rollback", async () => {
    const adapter = new FrameAdapter();
    const tx = adapter.savepoints();
    let undone: boolean | undefined;
    let anyUndone: boolean | undefined;
    await adapter.transaction(async () => {
      const inFlow = asked(adapter);
      await tx.savepoint("after");
      await tx.rollbackToSavepoint("after");
      undone = inFlow.madeHereUndone();
      anyUndone = inFlow.undone();
    });
    expect(anyUndone).toBe(true);
    expect(undone).toBe(false);
  });

  it.each([
    ["releases", false],
    ["rolls back", true],
  ])(
    "is undone by a rollback to a savepoint whose name a part reused, once that part %s",
    async (_ending, partThrows) => {
      const adapter = new FrameAdapter();
      const tx = adapter.savepoints();
      const ran: string[] = [];
      let undone: boolean | undefined;
      await adapter.transaction(async () => {
        await tx.savepoint("item");
        const inFlow = asked(adapter);
        await adapter.hold(() => ran.push("take the place"));
        await adapter
          .transaction(async () => {
            // Set inside the part and never released: the part's own end
            // ends it, as SQL does.
            await tx.savepoint("item");
            if (partThrows) throw new Error("the part refuses");
          })
          .catch(() => undefined);
        // Back to the first "item", the only one SQL still has.
        await tx.rollbackToSavepoint("item");
        undone = inFlow.madeHereUndone();
      });
      expect(adapter.statements).toEqual([
        "BEGIN",
        'SAVEPOINT "item"',
        "SAVEPOINT 1",
        'SAVEPOINT "item"',
        partThrows ? "ROLLBACK TO 1" : "RELEASE 1",
        'ROLLBACK TO SAVEPOINT "item"',
        "COMMIT",
      ]);
      expect(undone).toBe(true);
      // The rollback took the write the effect announced.
      expect(ran).toEqual([]);
    }
  );

  it("keeps a savepoint the context set inside a flat part, which ends none", async () => {
    const adapter = new FrameAdapter();
    adapter.flatJoin = true;
    const tx = adapter.savepoints();
    const ran: string[] = [];
    let undone: boolean | undefined;
    await adapter.transaction(async () => {
      await adapter.transaction(async () => {
        await tx.savepoint("item");
      });
      const inFlow = asked(adapter);
      await adapter.hold(() => ran.push("take the place"));
      await tx.rollbackToSavepoint("item");
      undone = inFlow.madeHereUndone();
    });
    expect(undone).toBe(true);
    // Its record kept, the rollback drops what it undid.
    expect(ran).toEqual([]);
  });

  it("is undone by a rollback to a savepoint the transaction has no record of", async () => {
    const adapter = new FrameAdapter();
    const tx = adapter.savepoints();
    let undone: boolean | undefined;
    await adapter.transaction(async () => {
      const inFlow = asked(adapter);
      await tx.rollbackToSavepoint("unrecorded");
      undone = inFlow.madeHereUndone();
    });
    expect(undone).toBe(true);
  });

  it("is undone when asked from a part that has closed, its write landing where it cannot tell", async () => {
    const adapter = new FrameAdapter();
    let undone: boolean | undefined;
    await adapter.transaction(async () => {
      let resume!: () => void;
      const gate = new Promise<void>(resolve => {
        resume = resolve;
      });
      let inFlow: ReturnType<typeof asked> | undefined;
      let late: Promise<void> | undefined;
      await adapter.transaction(async () => {
        // Started in the part and deliberately not awaited: it writes after
        // the part has released.
        late = (async () => {
          await gate;
          await adapter.transaction(async () => undefined);
          inFlow = asked(adapter);
        })();
      });
      // A sibling open while that write lands: the write joins it.
      await adapter
        .transaction(async () => {
          resume();
          await late;
          throw new Error("the sibling refuses");
        })
        .catch(() => undefined);
      undone = inFlow?.madeHereUndone();
    });
    expect(undone).toBe(true);
  });
});
