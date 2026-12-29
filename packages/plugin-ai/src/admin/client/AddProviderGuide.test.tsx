// @vitest-environment jsdom

/**
 * "Add provider" is a guide, since providers are named in nextly.config.ts:
 * pick one, read its warnings, choose where its key lives, and copy the
 * exact line to add. Saving the key here is offered only where the config
 * allows it, and said to need the site's secret.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ProviderKindGuide } from "../contract";

import { AddProviderGuide } from "./AddProviderGuide";

const KINDS: ProviderKindGuide[] = [
  {
    kind: "openai",
    keySets: [{ variables: ["OPENAI_API_KEY"] }],
    warnings: [],
  },
  {
    kind: "anthropic",
    keySets: [{ variables: ["ANTHROPIC_API_KEY"] }],
    warnings: [],
  },
  {
    kind: "google",
    keySets: [{ variables: ["GOOGLE_GENERATIVE_AI_API_KEY"] }],
    warnings: ["free-tier-may-train"],
  },
  {
    kind: "mistral",
    keySets: [{ variables: ["MISTRAL_API_KEY"] }],
    warnings: ["free-tier-may-train"],
  },
  { kind: "azure", keySets: [{ variables: ["AZURE_API_KEY"] }], warnings: [] },
  {
    kind: "bedrock",
    keySets: [
      { variables: ["AWS_BEARER_TOKEN_BEDROCK"] },
      {
        variables: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
        temporary: "AWS_SESSION_TOKEN",
      },
    ],
    warnings: [],
  },
  {
    kind: "gateway",
    keySets: [{ variables: ["AI_GATEWAY_API_KEY"] }],
    warnings: ["gateway-falls-back-to-vercel-keys"],
  },
  { kind: "openai-compatible", keySets: [], warnings: [] },
];

function guide(
  overrides: Partial<Parameters<typeof AddProviderGuide>[0]> = {}
) {
  render(
    <AddProviderGuide
      open
      kinds={KINDS}
      storedKeys
      secretPresent
      onClose={vi.fn()}
      {...overrides}
    />
  );
}

function pick(kind: string): void {
  fireEvent.change(screen.getByLabelText("Provider"), {
    target: { value: kind },
  });
}

function line(): string | null {
  return screen.getByText(/^ai\(\{ providers:/).textContent;
}

describe("the Add provider guide", () => {
  it("offers every kind, and the line that adds the one picked to nextly.config.ts", () => {
    guide();
    expect(screen.getByRole("dialog", { name: "Add a provider" })).toBeTruthy();
    const options = [
      ...(screen.getByLabelText("Provider") as HTMLSelectElement).options,
    ].map(option => option.textContent);
    expect(options).toEqual([
      "OpenAI",
      "Anthropic",
      "Google",
      "Mistral",
      "Azure OpenAI",
      "Amazon Bedrock",
      "Vercel AI Gateway",
      "OpenAI-compatible (Ollama, LM Studio, OpenRouter…)",
    ]);
    expect(line()).toBe('ai({ providers: [{ kind: "openai" }] })');
    pick("mistral");
    expect(line()).toBe('ai({ providers: [{ kind: "mistral" }] })');
  });

  it("shows the warnings of the kind picked", () => {
    guide();
    expect(screen.queryByText(/free-tier/)).toBeNull();
    pick("google");
    expect(
      screen.getByText(
        "A free-tier Google key lets Google use what you send to improve its models. Use a paid key for site content."
      )
    ).toBeTruthy();
    pick("mistral");
    expect(
      screen.getByText(
        "On Mistral’s free plan, Mistral may use what you send to train its models, and it doesn’t say whether paid plans differ. To opt out, turn off “Anonymous improvement data” under Privacy in Mistral’s Admin panel. (Mistral’s terms, read 23 December 2026.)"
      )
    ).toBeTruthy();
    pick("gateway");
    expect(
      screen.getByText(
        "With your own key, the Gateway falls back to Vercel’s keys when yours fails, unless “No Fallback to Vercel Keys” is turned on in Vercel."
      )
    ).toBeTruthy();
  });

  it("asks an OpenAI-compatible service's name and address, warns as the address calls for, and writes them into the line", () => {
    guide();
    pick("openai-compatible");
    expect(screen.getByText(/Best effort: local models/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "remote" },
    });
    fireEvent.change(screen.getByLabelText("Address"), {
      target: { value: "http://models.example.com/v1" },
    });
    expect(screen.queryByText(/Best effort/)).toBeNull();
    expect(
      screen.getByText(/isn’t HTTPS and isn’t on this machine/)
    ).toBeTruthy();
    expect(line()).toBe(
      'ai({ providers: [{ kind: "openai-compatible", id: "remote", baseURL: "http://models.example.com/v1" }] })'
    );
  });

  it("asks where the key is: on the server, naming its variable, or saved here once the provider is configured", () => {
    guide();
    const where = screen.getByRole("group", { name: "Where is the key?" });
    expect(where.textContent).toContain(
      "Set OPENAI_API_KEY where the site is deployed, then restart the site."
    );
    expect(where.textContent).toContain("save its key in Providers and keys");
    expect(where.textContent).toContain(
      "If the server also has OPENAI_API_KEY, the server’s key is used."
    );
    const server = screen.getByRole("radio", {
      name: /On the server/,
    }) as HTMLInputElement;
    expect(server.checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Saved here/ }));
    expect(
      (screen.getByRole("radio", { name: /Saved here/ }) as HTMLInputElement)
        .checked
    ).toBe(true);
  });

  it("offers only the server while the config turns saving off, saying why", () => {
    guide({ storedKeys: false });
    const saved = screen.getByRole("radio", {
      name: /Saved here/,
    }) as HTMLInputElement;
    expect(saved.disabled).toBe(true);
    expect(screen.getByText(/storedKeys: false/)).toBeTruthy();
    expect(
      (screen.getByRole("radio", { name: /On the server/ }) as HTMLInputElement)
        .checked
    ).toBe(true);
  });

  it("says a key can't be saved here without a site secret, when saving here is chosen", () => {
    guide({ secretPresent: false });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Saved here/ }));
    expect(screen.getByRole("alert").textContent).toContain("NEXTLY_SECRET");
  });

  it("names a provider's alternative credentials apart, each set whole", () => {
    guide();
    pick("bedrock");
    expect(
      screen.getByRole("group", { name: "Where is the key?" }).textContent
    ).toContain(
      "Set AWS_BEARER_TOKEN_BEDROCK, or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (and AWS_SESSION_TOKEN for temporary credentials), where the site is deployed"
    );
  });

  it("drops the copied note once the line changes, so it never vouches for another line", async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn(() => Promise.resolve()) },
    });
    guide();
    pick("openai");
    fireEvent.click(screen.getByRole("button", { name: "Copy the line" }));
    expect(
      await screen.findByText("Copied the line to the clipboard.")
    ).toBeTruthy();
    pick("mistral");
    expect(screen.queryByText("Copied the line to the clipboard.")).toBeNull();
  });
});
