export type RouteName =
  | "dashboard"
  | "stores"
  | "store-new"
  | "store"
  | "journeys"
  | "journey-new"
  | "journey"
  | "journey-edit"
  | "runs"
  | "run"
  | "incidents"
  | "incident"
  | "channels"
  | "secrets"
  | "workspace"
  | "members"
  | "profile"
  | "onboarding"
  | "login"
  | "register"
  | "reset"
  | "reset-password"
  | "logout"
  | "unknown";

export type Route = {name: RouteName; id?: string; token?: string};

const AUTH_ROUTES = new Set<RouteName>([
  "login",
  "register",
  "reset",
  "reset-password",
]);

export function isAuthRoute(route: Route): boolean {
  return AUTH_ROUTES.has(route.name);
}

export function parseRoute(hash: string, search = ""): Route {
  const raw = hash.replace(/^#/, "").replace(/^\/+/, "");
  const [pathPart, hashQuery = ""] = raw.split("?");
  const segments = pathPart.split("/").filter(Boolean).map(decodeURIComponent);
  const params = new URLSearchParams(search);
  for (const [key, value] of new URLSearchParams(hashQuery)) params.set(key, value);
  const token = params.get("token") ?? undefined;
  const [first, second] = segments;

  if (!first) {
    if (token) return {name: "reset-password", token};
    return {name: "dashboard"};
  }

  switch (first) {
    case "dashboard":
    case "overview":
      return {name: "dashboard"};
    case "stores":
      if (second === "new") return {name: "store-new"};
      if (second) return {name: "store", id: second};
      return {name: "stores"};
    case "journeys":
      if (second === "new") return {name: "journey-new"};
      if (second && segments[2] === "edit") return {name: "journey-edit", id: second};
      if (second) return {name: "journey", id: second};
      return {name: "journeys"};
    case "runs":
      return second ? {name: "run", id: second} : {name: "runs"};
    case "incidents":
      return second ? {name: "incident", id: second} : {name: "incidents"};
    case "channels":
      return {name: "channels"};
    case "secrets":
      return {name: "secrets"};
    case "workspace":
    case "settings":
      return {name: "workspace"};
    case "members":
      return {name: "members"};
    case "profile":
      return {name: "profile"};
    case "onboarding":
      return {name: "onboarding"};
    case "login":
      return {name: "login"};
    case "register":
      return {name: "register"};
    case "reset":
      return {name: "reset"};
    case "reset-password":
      return {name: "reset-password", token: token ?? second};
    case "logout":
      return {name: "logout"};
    default:
      return {name: "unknown"};
  }
}

export function routePath(route: Route): string {
  switch (route.name) {
    case "store":
      return `#/stores/${encodeURIComponent(route.id ?? "")}`;
    case "store-new":
      return "#/stores/new";
    case "journey":
      return `#/journeys/${encodeURIComponent(route.id ?? "")}`;
    case "journey-edit":
      return `#/journeys/${encodeURIComponent(route.id ?? "")}/edit`;
    case "journey-new":
      return "#/journeys/new";
    case "run":
      return `#/runs/${encodeURIComponent(route.id ?? "")}`;
    case "incident":
      return `#/incidents/${encodeURIComponent(route.id ?? "")}`;
    case "dashboard":
      return "#/dashboard";
    default:
      return `#/${route.name}`;
  }
}
