import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { sensorApi, type ProfileInput, type TestInput } from "../../api/sensor";
import type { TestKind } from "../../components/sensor/characterize";

const profilesKey = ["sensor-profiles"];
const testsKey = ["sensor-tests"];

export const useSensorProfiles = () => useQuery({ queryKey: profilesKey, queryFn: sensorApi.profiles });
export const useCharacterizationTests = () => useQuery({ queryKey: testsKey, queryFn: sensorApi.tests });
export const useSensorLibrary = (enabled = true) => useQuery({ queryKey: ["sensor-library"], queryFn: sensorApi.library, enabled });

/** The default profile, if there is one (else the first). */
export function useDefaultProfile() {
  const q = useSensorProfiles();
  return { ...q, profile: q.data?.find((p) => p.is_default) ?? q.data?.[0] ?? null };
}

export function useSaveProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: ProfileInput }) =>
      id ? sensorApi.updateProfile(id, input) : sensorApi.createProfile({ ...input, name: input.name ?? "New profile" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: profilesKey }),
  });
}

export function useDeleteProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: sensorApi.deleteProfile,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: profilesKey });
      qc.invalidateQueries({ queryKey: testsKey });
    },
  });
}

export function useSaveTest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: TestInput }) =>
      id ? sensorApi.updateTest(id, input) : sensorApi.createTest({ ...input, name: input.name ?? "New test", kind: input.kind as TestKind }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: testsKey });
      qc.invalidateQueries({ queryKey: profilesKey });
    },
  });
}

export function useDeleteTest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: sensorApi.deleteTest,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: testsKey });
      qc.invalidateQueries({ queryKey: profilesKey });
    },
  });
}
