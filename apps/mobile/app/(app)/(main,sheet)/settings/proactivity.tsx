import { useLocalSearchParams } from "expo-router";
import { InitiativeScreen } from "@/features/right-hand/Initiatives";

export default function PersonalSettingsRoute() {
  const { item, summary } = useLocalSearchParams<{ item?: string; summary?: string }>();
  return <InitiativeScreen item={item} summary={summary} />;
}
