import { GatherlaneStore } from "./domain.ts";
import { dispatch, requireAdmin, body, json } from "./shared.ts";
export const store = new GatherlaneStore();
export const handle = (request: Request) =>
  dispatch(request, async (req, path, method) => {
    if (path === "/api/health" && method === "GET")
      return json({ ok: true, mode: "demo", persistent: false });
    if (path === "/api/admin/requests" && method === "GET") {
      requireAdmin(req);
      return json(store.dashboard());
    }
    if (path === "/api/admin/requests" && method === "POST") {
      requireAdmin(req);
      return json(store.create(await body(req)), 201);
    }
    if (path === "/api/admin/audit" && method === "GET") {
      requireAdmin(req);
      return json({ events: store.events });
    }
    const action = path.match(/^\/api\/admin\/requests\/([^/]+)\/(revoke|remind)$/);
    if (action && method === "POST") {
      requireAdmin(req);
      return json(action[2] === "revoke" ? store.revoke(action[1]) : store.remind(action[1]));
    }
    const review = path.match(/^\/api\/admin\/requests\/([^/]+)\/items\/([^/]+)\/review$/);
    if (review && method === "POST") {
      requireAdmin(req);
      const d = await body(req);
      return json(store.review(review[1], review[2], d.status, d.note));
    }
    const publicRequest = path.match(/^\/api\/public\/([^/]+)$/);
    if (publicRequest && method === "GET") return json(store.public(publicRequest[1]));
    const submit = path.match(/^\/api\/public\/([^/]+)\/items\/([^/]+)\/submit$/);
    if (submit && method === "POST")
      return json(store.submit(submit[1], submit[2], await body(req)));
    return json({ error: "Not found" }, 404);
  });
