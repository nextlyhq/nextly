/**
 * The query client `QueryProvider` registers for reads started outside React
 * (a route's first read, as the route is preloaded) is the one its screens
 * read. In Strict Mode, as the admin runs in development, React calls a state
 * initializer twice and keeps the first result: a client registered from
 * inside the initializer would be the discarded second one, and a read
 * started ahead would fill a cache no screen reads.
 */
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../admin-startup", () => ({ beginAdminStartup: () => undefined }));

import { adminQueryClient } from "@admin/lib/api/admin-query-client";

import { QueryProvider } from "../QueryProvider";

describe("the query client QueryProvider registers", () => {
  it("is the one its screens read, in Strict Mode too", () => {
    let read: QueryClient | null = null;
    function Screen() {
      read = useQueryClient();
      return null;
    }
    render(
      <StrictMode>
        <QueryProvider>
          <Screen />
        </QueryProvider>
      </StrictMode>
    );
    expect(read).not.toBeNull();
    expect(adminQueryClient()).toBe(read);
  });
});
