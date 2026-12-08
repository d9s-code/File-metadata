import { api } from "./client";
import type { OperationalModePlan } from "./operationalModes";
import type { ProfileValues, SensorProfile } from "../components/sensor/profile";
import type { CharacterizationTest, StepResult, TestKind, TestSetup } from "../components/sensor/characterize";

/** Every operational mode of every Emitter, with its plan: what the sensor's reports are predicted from. */
export interface LibraryOperationalMode {
  id: string;
  emitter_id: string;
  emitter_name: string;
  designation: string | null;
  parent_id: string | null;
  name: string;
  plan: OperationalModePlan | null;
  sort_order: number;
}

export interface ProfileInput {
  name?: string;
  description?: string | null;
  is_default?: boolean;
  values?: ProfileValues;
}

export interface TestInput {
  name?: string;
  profile_id?: string | null;
  kind?: TestKind;
  setup?: TestSetup;
  results?: StepResult[];
  notes?: string | null;
}

export const sensorApi = {
  profiles: () => api.get<SensorProfile[]>("/sensor/profiles"),
  createProfile: (input: ProfileInput & { name: string }) => api.post<SensorProfile>("/sensor/profiles", input),
  updateProfile: (id: string, input: ProfileInput) => api.patch<SensorProfile>(`/sensor/profiles/${id}`, input),
  deleteProfile: (id: string) => api.delete<void>(`/sensor/profiles/${id}`),
  tests: () => api.get<CharacterizationTest[]>("/sensor/tests"),
  createTest: (input: TestInput & { name: string; kind: TestKind }) => api.post<CharacterizationTest>("/sensor/tests", input),
  updateTest: (id: string, input: TestInput) => api.patch<CharacterizationTest>(`/sensor/tests/${id}`, input),
  deleteTest: (id: string) => api.delete<void>(`/sensor/tests/${id}`),
  library: () => api.get<LibraryOperationalMode[]>("/sensor/library"),
};
