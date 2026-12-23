// @vitest-environment jsdom

/**
 * The Models page puts its parts together from the routes that own them: the
 * status, each provider and role, and the writes each dialog makes, to the
 * route that owns it, after which the settings are read again. In both
 * colour modes' tokens alone.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  usePluginRoute: vi.fn(),
  writePluginRoute: vi.fn(),
  toastMutationResult: vi.fn(),
}));

import {
  toastMutationResult,
  usePluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

import type { ModelsView, SettingsStatus } from "../contract";

import { expectThemeColours, MODES, renderIn } from "./__tests__/theme";
import { AIModelsPage } from "./ModelsPage";

const read = vi.mocked(usePluginRoute);
const write = vi.mocked(writePluginRoute);
const refetch = vi.fn();

const STATUS: SettingsStatus = {
  storedKeys: true,
  providers: [
    {
      id: "openai",
      kind: "openai",
      key: {
        provider: "openai",
        source: "environment",
        variable: "OPENAI_API_KEY",
        lastFour: "wren",
        saved: null,
        serverKeyWins: false,
        askAgain: false,
        savingAllowed: true,
      },
      proposed: {},
      listChecked: "2026-12-14",
      note: null,
    },
    {
      id: "anthropic",
      kind: "anthropic",
      key: {
        provider: "anthropic",
        source: "stored",
        variable: "ANTHROPIC_API_KEY",
        lastFour: "3f9a",
        saved: {
          lastFour: "3f9a",
          setBy: "u1",
          setAt: "2026-11-12T10:00:00.000Z",
          revision: "a1b2c3d4e5f60718",
          readable: true,
        },
        serverKeyWins: false,
        askAgain: false,
        savingAllowed: true,
      },
      proposed: {},
      listChecked: "2026-12-14",
      note: null,
    },
  ],
  roles: {
    fast: {
      role: "fast",
      provider: "openai",
      model: "gpt-5-mini",
      tested: "known",
      setIn: "config",
      secondProvider: false,
    },
    writer: {
      role: "writer",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      tested: "known",
      setIn: "settings",
      secondProvider: false,
    },
    vision: null,
    embedding: null,
    image: null,
  },
  unusedKeys: [],
};

const VIEW: ModelsView = {
  providers: [
    {
      id: "openai",
      address: null,
      warnings: [],
      candidates: { writer: ["gpt-5"] },
    },
    {
      id: "anthropic",
      address: null,
      warnings: [],
      candidates: { writer: ["claude-sonnet-4-5", "claude-haiku-4-5"] },
    },
  ],
  secretPresent: true,
  kinds: [
    {
      kind: "openai",
      keySets: [{ variables: ["OPENAI_API_KEY"] }],
      warnings: [],
    },
  ],
};

beforeEach(() => {
  read.mockReset();
  write.mockReset();
  refetch.mockReset();
  vi.mocked(toastMutationResult).mockReset();
  read.mockImplementation(({ path }) => {
    const data =
      path === "/settings"
        ? STATUS
        : path === "/admin-view/models"
          ? VIEW
          : path.startsWith("/admin-view/people")
            ? { people: { u1: "Ada Lovelace" } }
            : undefined;
    return {
      data,
      pending: false,
      error: null,
      refetch,
      fetching: false,
    } as ReturnType<typeof usePluginRoute>;
  });
});

/** The Models page with the writer role on Anthropic, its fallback the one given. */
function withWriterFallback(fallback: {
  provider: string;
  model: string;
}): void {
  const writer = {
    ...STATUS.roles.writer,
    secondProvider: true,
    fallback: { ...fallback, tested: "known" },
  };
  read.mockImplementation(
    ({ path }) =>
      ({
        data:
          path === "/settings"
            ? ({
                ...STATUS,
                roles: { ...STATUS.roles, writer },
              } as unknown as SettingsStatus)
            : path === "/admin-view/models"
              ? VIEW
              : { people: {} },
        pending: false,
        error: null,
        refetch,
        fetching: false,
      }) as ReturnType<typeof usePluginRoute>
  );
}

describe("the Models page", () => {
  it("draws the status, each provider and each role from the routes that own them", () => {
    renderIn("light", <AIModelsPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "AI models" })
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "AI is set up" })).toBeTruthy();
    const providers = screen.getByRole("region", {
      name: "Providers and keys",
    });
    expect(within(providers).getByText(/added by Ada Lovelace/)).toBeTruthy();
    expect(within(providers).getByText("Used by Fast")).toBeTruthy();
    const roles = screen.getByRole("region", { name: "Models for each role" });
    expect(within(roles).getAllByRole("listitem")).toHaveLength(5);
  });

  it("saves a replaced key to the key's route, then reads the settings again", async () => {
    write.mockResolvedValue({
      message: "The key is saved, encrypted.",
      item: {},
    });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Replace key for Anthropic" })
    );
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "sk-ant-next-1a2b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(write).toHaveBeenCalledWith({
      plugin: "@nextlyhq/plugin-ai",
      path: "/keys/anthropic",
      method: "PUT",
      body: { key: "sk-ant-next-1a2b" },
    });
  });

  it("removes a saved key through the key's route, leaving the provider in the config", async () => {
    write.mockResolvedValue({ message: "The saved key is removed.", item: {} });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove saved key for Anthropic" })
    );
    const dialog = screen.getByRole("dialog", {
      name: "Remove Anthropic’s saved key?",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove saved key" })
    );
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith({
        plugin: "@nextlyhq/plugin-ai",
        path: "/keys/anthropic",
        method: "DELETE",
      })
    );
  });

  it("saves a role's model to the role's route, and shows the route's refusal beside the field", async () => {
    write.mockRejectedValueOnce(new Error("That model can’t write text."));
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: JSON.stringify(["anthropic", "claude-haiku-4-5"]) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "can’t write text"
    );
    expect(write).toHaveBeenCalledWith({
      plugin: "@nextlyhq/plugin-ai",
      path: "/roles/writer",
      method: "PUT",
      body: { provider: "anthropic", model: "claude-haiku-4-5" },
    });
  });

  it("lists a key saved for a provider the config no longer names, which can be removed", async () => {
    const withUnused = {
      ...STATUS,
      unusedKeys: [
        {
          provider: "mistral",
          lastFour: "9a1c",
          setAt: "2026-11-01T00:00:00.000Z",
        },
      ],
    };
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? withUnused
              : path === "/admin-view/models"
                ? VIEW
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: false,
        }) as ReturnType<typeof usePluginRoute>
    );
    write.mockResolvedValue({ message: "The saved key is removed.", item: {} });
    renderIn("light", <AIModelsPage />);
    expect(screen.getByText(/A key saved for mistral/).textContent).toContain(
      "isn’t used: mistral isn’t in nextly.config.ts."
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remove saved key for mistral" })
    );
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith({
        plugin: "@nextlyhq/plugin-ai",
        path: "/keys/mistral",
        method: "DELETE",
      })
    );
  });

  it("reads the settings again after Test my key, so a model it passed loses Untested, keeping the report", async () => {
    write.mockResolvedValue({
      report: {
        checks: [
          {
            kind: "role",
            provider: "openai",
            role: "writer",
            fallback: false,
            model: "gpt-5",
            result: "passed",
            message: "Answered.",
            code: null,
            docs: null,
            ms: 600,
            costMicroUsd: 100,
          },
        ],
      },
    });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(
      await screen.findByRole("heading", { name: "AI is set up and working" })
    ).toBeTruthy();
  });

  it("drops a test's result when a key is saved while it runs, rather than report the old key working", async () => {
    let finishTest: (answer: object) => void = () => {};
    write.mockImplementation(({ path }) =>
      path === "/test"
        ? new Promise<object>(resolve => (finishTest = resolve))
        : Promise.resolve({ message: "Saved.", item: {} })
    );
    renderIn("light", <AIModelsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Replace key for Anthropic" })
    );
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "sk-ant-next-1a2b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    finishTest({
      report: {
        checks: [
          {
            kind: "role",
            provider: "anthropic",
            role: "writer",
            fallback: false,
            model: "claude-sonnet-4-5",
            result: "passed",
            message: "Answered.",
            code: null,
            docs: null,
            ms: 600,
            costMicroUsd: 100,
          },
        ],
      },
    });
    // Shown under the button and announced to a screen reader alike.
    expect(
      await screen.findAllByText(
        "The settings changed while the test ran. Press Test my key again."
      )
    ).toHaveLength(2);
    expect(
      screen.queryByRole("heading", { name: "AI is set up and working" })
    ).toBeNull();
  });

  it("says why Test my key couldn't run, never as a success", async () => {
    write.mockRejectedValueOnce(new Error("You may not test the key."));
    renderIn("light", <AIModelsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Test my key" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "You may not test the key."
    );
    expect(vi.mocked(toastMutationResult)).not.toHaveBeenCalled();
  });

  it("says why an unused saved key couldn't be removed, beside it", async () => {
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? {
                  ...STATUS,
                  unusedKeys: [
                    {
                      provider: "mistral",
                      lastFour: "9a1c",
                      setAt: "2026-11-01T00:00:00.000Z",
                    },
                  ],
                }
              : path === "/admin-view/models"
                ? VIEW
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: false,
        }) as ReturnType<typeof usePluginRoute>
    );
    write.mockRejectedValueOnce(new Error("The key couldn’t be removed."));
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove saved key for mistral" })
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The key couldn’t be removed."
    );
    expect(refetch).not.toHaveBeenCalled();
  });

  it("keeps an embedding role's fallback when its model is saved again, and offers to change it", async () => {
    const embedding = {
      role: "embedding",
      provider: "openai",
      model: "text-embedding-3-small",
      tested: "known",
      setIn: "settings",
      secondProvider: true,
      fallback: { provider: "anthropic", model: "voyage-3" },
    } as const;
    const withFallback = {
      ...STATUS,
      roles: { ...STATUS.roles, embedding },
    } as unknown as SettingsStatus;
    const view = {
      ...VIEW,
      providers: VIEW.providers.map(provider => ({
        ...provider,
        candidates: {
          ...provider.candidates,
          embedding:
            provider.id === "openai"
              ? ["text-embedding-3-small"]
              : ["voyage-3"],
        },
      })),
    };
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? withFallback
              : path === "/admin-view/models"
                ? view
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: false,
        }) as ReturnType<typeof usePluginRoute>
    );
    write.mockResolvedValue({ message: "Saved.", item: {} });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Embedding" })
    );
    expect(screen.getByLabelText(/Fallback/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith({
        plugin: "@nextlyhq/plugin-ai",
        path: "/roles/embedding",
        method: "PUT",
        body: {
          provider: "openai",
          model: "text-embedding-3-small",
          fallback: { provider: "anthropic", model: "voyage-3" },
        },
      })
    );
  });

  it("names every button with the words it shows, for speech input (WCAG 2.5.3)", () => {
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? {
                  ...STATUS,
                  unusedKeys: [
                    {
                      provider: "mistral",
                      lastFour: "9a1c",
                      setAt: "2026-11-01T00:00:00.000Z",
                    },
                  ],
                }
              : path === "/admin-view/models"
                ? VIEW
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: false,
        }) as ReturnType<typeof usePluginRoute>
    );
    renderIn("light", <AIModelsPage />);
    const labelled = screen
      .getAllByRole("button")
      .filter(button => button.hasAttribute("aria-label"));
    expect(labelled.length).toBeGreaterThan(3);
    for (const button of labelled) {
      const shown = (button.textContent ?? "").trim().toLowerCase();
      expect(button.getAttribute("aria-label")?.toLowerCase()).toContain(shown);
    }
  });

  it("sends an image role's saved fallback back as provider and model alone", async () => {
    const image = {
      role: "image",
      provider: "openai",
      model: "gpt-image-1",
      tested: "known",
      setIn: "settings",
      secondProvider: true,
      fallback: {
        provider: "anthropic",
        model: "an-image-model",
        tested: "known",
      },
    } as const;
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? ({
                  ...STATUS,
                  roles: { ...STATUS.roles, image },
                } as unknown as SettingsStatus)
              : path === "/admin-view/models"
                ? {
                    ...VIEW,
                    providers: VIEW.providers.map(provider => ({
                      ...provider,
                      candidates: {
                        ...provider.candidates,
                        image: provider.id === "openai" ? ["gpt-image-1"] : [],
                      },
                    })),
                  }
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: false,
        }) as ReturnType<typeof usePluginRoute>
    );
    write.mockResolvedValue({ message: "Saved.", item: {} });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Image" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith({
        plugin: "@nextlyhq/plugin-ai",
        path: "/roles/image",
        method: "PUT",
        body: {
          provider: "openai",
          model: "gpt-image-1",
          fallback: { provider: "anthropic", model: "an-image-model" },
        },
      })
    );
  });

  it("drops an image role's saved fallback when its model moves to that fallback's provider", async () => {
    const image = {
      role: "image",
      provider: "openai",
      model: "gpt-image-1",
      tested: "known",
      setIn: "settings",
      secondProvider: true,
      fallback: {
        provider: "anthropic",
        model: "an-image-model",
        tested: "known",
      },
    } as const;
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? ({
                  ...STATUS,
                  roles: { ...STATUS.roles, image },
                } as unknown as SettingsStatus)
              : path === "/admin-view/models"
                ? {
                    ...VIEW,
                    providers: VIEW.providers.map(provider => ({
                      ...provider,
                      candidates: {
                        ...provider.candidates,
                        image:
                          provider.id === "openai"
                            ? ["gpt-image-1"]
                            : ["an-image-model"],
                      },
                    })),
                  }
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: false,
        }) as ReturnType<typeof usePluginRoute>
    );
    write.mockResolvedValue({ message: "Saved.", item: {} });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Image" })
    );
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: JSON.stringify(["anthropic", "an-image-model"]) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith({
        plugin: "@nextlyhq/plugin-ai",
        path: "/roles/image",
        method: "PUT",
        body: { provider: "anthropic", model: "an-image-model" },
      })
    );
  });

  it("takes a fallback model typed by name, for a provider whose list doesn't name it", async () => {
    write.mockResolvedValue({ message: "Saved.", item: {} });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    fireEvent.change(screen.getByLabelText("Fallback model (optional)"), {
      target: { value: "\u0000otheropenai" },
    });
    fireEvent.change(screen.getByLabelText("Fallback model name"), {
      target: { value: "my-own-deployment" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith({
        plugin: "@nextlyhq/plugin-ai",
        path: "/roles/writer",
        method: "PUT",
        body: {
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          fallback: { provider: "openai", model: "my-own-deployment" },
        },
      })
    );
  });

  it("opens no role draft while the settings are read again, so none starts from the old model", () => {
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? STATUS
              : path === "/admin-view/models"
                ? VIEW
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: path === "/settings",
        }) as ReturnType<typeof usePluginRoute>
    );
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps an open role draft, and what it chose, while the settings are read again in the background", () => {
    let refreshing = false;
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? STATUS
              : path === "/admin-view/models"
                ? VIEW
                : { people: {} },
          pending: false,
          error: null,
          refetch,
          fetching: path === "/settings" && refreshing,
        }) as ReturnType<typeof usePluginRoute>
    );
    const view = renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    const chosen = JSON.stringify(["anthropic", "claude-haiku-4-5"]);
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: chosen },
    });
    refreshing = true;
    view.rerender(
      <div className="nextly-admin">
        <AIModelsPage />
      </div>
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe(
      chosen
    );
  });

  it("stops offering a saved fallback the list doesn't name once the first model is on its provider", () => {
    withWriterFallback({ provider: "openai", model: "my-deployment" });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    const fallback = () =>
      screen.getByLabelText("Fallback model (optional)") as HTMLSelectElement;
    expect([...fallback().options].map(option => option.text)).toContain(
      "my-deployment (current)"
    );
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: JSON.stringify(["openai", "gpt-5"]) },
    });
    expect(
      screen.queryByLabelText("Fallback model (optional)") === null ||
        ![...fallback().options].some(option =>
          option.text.includes("my-deployment")
        )
    ).toBe(true);
  });

  it("holds Save while a fallback typed by name has no name, rather than drop the saved one", () => {
    withWriterFallback({ provider: "openai", model: "gpt-5" });
    renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    fireEvent.change(screen.getByLabelText("Fallback model (optional)"), {
      target: { value: "\u0000otheropenai" },
    });
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps an open role draft when a background read fails, saying so with Try again", () => {
    let failed = false;
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === "/settings"
              ? STATUS
              : path === "/admin-view/models"
                ? VIEW
                : { people: {} },
          pending: false,
          error:
            path === "/settings" && failed
              ? new Error("The settings couldn’t be read.")
              : null,
          refetch,
          fetching: false,
        }) as ReturnType<typeof usePluginRoute>
    );
    const view = renderIn("light", <AIModelsPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Change the model for Writer" })
    );
    failed = true;
    view.rerender(
      <div className="nextly-admin">
        <AIModelsPage />
      </div>
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("opens the Add provider guide, which adds nothing itself", () => {
    renderIn("light", <AIModelsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    expect(screen.getByRole("dialog", { name: "Add a provider" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(write).not.toHaveBeenCalled();
  });

  it.each(MODES)("takes its colours from the theme's tokens in %s", mode => {
    const { container } = renderIn(mode, <AIModelsPage />);
    expectThemeColours(container);
  });
});
