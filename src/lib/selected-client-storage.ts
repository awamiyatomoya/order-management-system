const STORAGE_KEY = "order-management:selected-client-id";

export function readSelectedClientId() {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeSelectedClientId(clientId: string) {
  if (typeof window === "undefined" || !clientId) {
    return;
  }

  try {
    localStorage.setItem(STORAGE_KEY, clientId);
  } catch {
    // ignore quota / privacy mode errors
  }
}

const SHOW_ENDED_KEY = "order-management:show-ended-clients";

/** 契約が終了したクライアントも選択肢に出すか（このブラウザだけの設定）。 */
export function readShowEndedClients() {
  if (typeof window === "undefined") {
    return false;
  }

  try {
    return localStorage.getItem(SHOW_ENDED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeShowEndedClients(show: boolean) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    if (show) {
      localStorage.setItem(SHOW_ENDED_KEY, "1");
    } else {
      localStorage.removeItem(SHOW_ENDED_KEY);
    }
  } catch {
    // ignore quota / privacy mode errors
  }
}

export function resolveSelectedClientId(
  clients: { id: string }[],
  options?: {
    urlClientId?: string;
    persistedClientId?: string | null;
  },
) {
  const candidates = [options?.urlClientId, options?.persistedClientId].filter(
    (value): value is string => Boolean(value),
  );

  for (const candidate of candidates) {
    if (clients.some((client) => client.id === candidate)) {
      return candidate;
    }
  }

  return clients[0]?.id ?? "";
}
