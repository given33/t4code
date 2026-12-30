import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { directoryMachine, directoryStore, googleDirectoryClient } from "./googleDirectory.ts";

const email = "a@example.test";
const machine = {
  environmentId: EnvironmentId.make("dev-box"),
  label: "Desk",
  addresses: ["http://192.168.2.8:3773", "https://desk.example.test"],
};

function fixture() {
  let selected: string | null = null;
  const files: { id: string; owner: string; description: string }[] = [];
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://www.googleapis.com");
    const owner = new Headers(init?.headers).get("Authorization")?.slice(7);
    if (!owner || owner === "expired") return new Response(null, { status: 401 });
    if (url.pathname.endsWith("/about"))
      return Response.json({
        user: { permissionId: owner, emailAddress: owner + "@example.test" },
      });
    const id = url.pathname.split("/").at(-1);
    if (init?.method === "GET") {
      expect(url.searchParams.get("spaces")).toBe("appDataFolder");
      return Response.json({ files: files.filter((f) => f.owner === owner) });
    }
    const index = files.findIndex((f) => f.owner === owner && f.id === id);
    if (init?.method === "DELETE") {
      expect(index).toBeGreaterThanOrEqual(0);
      files.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(String(init?.body));
    if (init?.method === "POST") {
      expect(body.parents).toEqual(["appDataFolder"]);
      files.push({ owner, id: String(files.length + 1), description: body.description });
    } else {
      expect(index).toBeGreaterThanOrEqual(0);
      files[index]!.description = body.description;
    }
    return Response.json({});
  });
  function client() {
    return googleDirectoryClient(
      {
        token: async () => selected,
        signOut: async () => {
          selected = null;
        },
      },
      transport,
    );
  }
  return {
    client,
    transport,
    files,
    select: (account: string) => {
      selected = account;
    },
  };
}

describe("Google device directory", () => {
  it("reads only app data, discovers another client's machine, updates and removes it, and clears state on logout", async () => {
    const { client, files, select, transport } = fixture();
    const host = client(),
      tablet = client();
    expect((await host("refresh")).email).toBeNull();
    expect(transport).not.toHaveBeenCalled();
    select("a");
    await host("signIn");
    await host({ email, publish: machine });
    expect((await tablet("signIn")).machines).toEqual([machine]);
    await host({ email, publish: { ...machine, label: "New desk" } });
    expect(files).toHaveLength(1);
    expect((await tablet("refresh")).machines[0]?.label).toBe("New desk");
    expect((await tablet({ email, remove: machine.environmentId })).machines).toEqual([]);
    expect((await host("refresh")).machines).toEqual([]);
    expect((await host("signOut")).email).toBeNull();
    expect(
      transport.mock.calls.every(([url]) =>
        String(url).startsWith("https://www.googleapis.com/drive/v3/"),
      ),
    ).toBe(true);
  });

  it("refuses an edit after an account change and drops stale data on token expiry", async () => {
    const { client, files, select } = fixture();
    const run = client();
    select("a");
    await run("signIn");
    await run({ email, publish: machine });
    select("b");
    expect(await run({ email, publish: machine })).toMatchObject({
      email: "b@example.test",
      machines: [],
    });
    expect(files).toHaveLength(1);
    select("a");
    expect((await run("refresh")).machines).toEqual([machine]);
    select("expired");
    expect(await run("refresh")).toEqual({ email: null, machines: [], error: "expired" });
  });

  it("prevents a stale window from changing the new account and removes all copies only for the owner", async () => {
    const { client, files, select } = fixture();
    const run = client();
    select("a");
    await run("signIn");
    await run({ email, publish: machine });
    files.push({ id: "duplicate", owner: "a", description: JSON.stringify(machine) });
    select("b");
    await run("signIn");
    await run({ email: "b@example.test", publish: machine });
    expect((await run({ email, remove: machine.environmentId })).machines).toEqual([machine]);
    expect(files).toHaveLength(3);
    select("a");
    expect((await run("signIn")).machines).toEqual([machine]);
    expect((await run({ email, remove: machine.environmentId })).machines).toEqual([]);
    expect(files.map((file) => file.owner)).toEqual(["b"]);
  });

  it("discards links with credentials or non-direct destinations and ignores malformed data", async () => {
    const input = {
      ...machine,
      addresses: [
        ...machine.addresses,
        "http://192.168.2.8:3773/",
        "https://bad.test/?pair=code",
        "https://user:pw@server.test",
        "https://host.test/#code",
        "http://127.0.0.1",
        "http://169.254.169.254",
        "http://example.com",
        "https://host.test/a",
        "file:///var/tmp",
      ],
    };
    expect(directoryMachine(input)).toEqual(machine);
    const { client, files, select } = fixture();
    files.push({ id: "f", owner: "a", description: "broken" });
    select("a");
    const run = client();
    await run("signIn");
    expect((await run({ email, publish: input })).machines).toEqual([machine]);
    expect(JSON.parse(files[1]!.description)).toEqual(machine);
  });

  it("retains devices after a failed list only when Drive confirms the same account", async () => {
    const { client, transport, select } = fixture();
    const run = client();
    select("a");
    await run("signIn");
    await run({ email, publish: machine });
    for (const user of ["a", "b"]) {
      select(user);
      transport
        .mockResolvedValueOnce(
          Response.json({ user: { permissionId: user, emailAddress: user + "@example.test" } }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await run("refresh")).toMatchObject({
        error: "sync",
        machines: user === "a" ? [machine] : [],
      });
    }
  });

  it("does not show the previous directory when refreshing fails", async () => {
    const { client, transport, select } = fixture();
    select("a");
    const store = directoryStore(client());
    await store.dispatch("signIn");
    await store.dispatch({ email, publish: machine });
    expect(store.snapshot().machines).toEqual([machine]);
    transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await store.dispatch("refresh");
    expect(store.snapshot()).toMatchObject({ busy: false, error: "sync", machines: [] });
  });
});
