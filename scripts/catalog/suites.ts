/**
 * The picture suites: the catalog's stories in Chrome (`web`, the default) and the phone app's screens on an Android
 * emulator (`phone`). Each has its own workflow, manifest artifact, commit status and comment, so the two never mix.
 */
export const SUITES = {
  web: {
    workflow: "catalog.yml",
    manifest: "picture-manifest",
    context: "Pictures",
    marker: "pictures",
    heading: "Pictures",
    example: "Kit/Actions/Button",
  },
  phone: {
    workflow: "phone.yml",
    manifest: "phone-picture-manifest",
    context: "Phone pictures",
    marker: "phone-pictures",
    heading: "Phone pictures",
    example: "Phone/Chat/Conversation",
  },
} as const;

export type SuiteName = keyof typeof SUITES;
export type Suite = (typeof SUITES)[SuiteName] & { name: SuiteName };

export function suiteOf(name = "web"): Suite {
  if (!Object.hasOwn(SUITES, name)) throw new Error(`--suite ${name}: write web or phone`);
  return { ...SUITES[name as SuiteName], name: name as SuiteName };
}

export const WEB = suiteOf("web");
