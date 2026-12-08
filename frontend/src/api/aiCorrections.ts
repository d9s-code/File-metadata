import { api } from "./client";

/** What an analyst told the AI chat it got wrong about an Emitter — given to it whenever it reads that Emitter. */
export interface AiCorrection {
  id: string;
  emitter_id: string;
  body: string;
  author_username: string | null;
  created_at: string;
  updated_at: string;
}

export const aiCorrectionsApi = {
  list: (emitterId: string) => api.get<AiCorrection[]>(`/emitters/${emitterId}/ai-corrections`),
  add: (emitterId: string, body: string) => api.post<AiCorrection>(`/emitters/${emitterId}/ai-corrections`, { body }),
  edit: (emitterId: string, id: string, body: string) => api.patch<AiCorrection>(`/emitters/${emitterId}/ai-corrections/${id}`, { body }),
  remove: (emitterId: string, id: string) => api.delete<void>(`/emitters/${emitterId}/ai-corrections/${id}`),
};
