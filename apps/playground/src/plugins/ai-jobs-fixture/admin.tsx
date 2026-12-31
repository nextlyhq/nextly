"use client";

/**
 * The AI jobs fixture's page, registered by a side-effect import in the
 * playground's admin route, as a real app loads a plugin's admin components: a
 * button that opens the question before a job, and the task's job below it.
 */
import {
  AIBulkConfirm,
  AIBulkJobPanel,
  type AIBulkWords,
} from "@nextlyhq/plugin-ai/admin";
import { Button, registerComponents } from "@nextlyhq/plugin-sdk/admin";
import { useState } from "react";

import { AI_JOBS_PAGE_COMPONENT } from "./constants";

const TASK = { owner: "ai-jobs-fixture", name: "alt-text" };
const TARGET = { collection: "media", field: "alt" };
const ENTRIES = Array.from({ length: 214 }, (_, at) => `image-${at}`);
const WORDS: AIBulkWords = {
  ask: "Write alt text",
  doing: "Writing alt text",
  made: "Alt text",
  one: "image",
  many: "images",
};

function AIJobsPage() {
  const [asking, setAsking] = useState(false);
  const [started, setStarted] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  return (
    <div className="grid gap-4 p-4">
      <h1 className="text-xl font-semibold text-foreground">Test images</h1>
      <div>
        <Button type="button" onClick={() => setAsking(true)}>
          Write alt text…
        </Button>
      </div>
      <AIBulkJobPanel
        task={TASK}
        words={WORDS}
        jobId={started}
        onReview={() => setReviewing(true)}
      />
      {reviewing ? <p>The feature’s own review opens here.</p> : null}
      {asking ? (
        <AIBulkConfirm
          task={TASK}
          target={TARGET}
          entries={ENTRIES}
          words={WORDS}
          onStarted={setStarted}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </div>
  );
}

registerComponents({ [AI_JOBS_PAGE_COMPONENT]: AIJobsPage });
