// Reads .feature files with Cucumber's own Gherkin parser. This is only how tests are written down: they run on the platform's own runner.
import { AstBuilder, compile, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import { IdGenerator, type Step } from '@cucumber/messages';

export type Scenario = { name: string; about: string; tags: string[]; steps: string[] };

/**
 * The scenarios of a feature, with any Background and Examples filled in and each step as one phrase.
 * The text block under a step becomes its last value: `When I send:` and a block reads as `When I send "the block"`.
 */
export function readFeature(text: string, uri = ''): Scenario[] {
  const newId = IdGenerator.uuid();
  const doc = new Parser(new AstBuilder(newId), new GherkinClassicTokenMatcher()).parse(text);
  const written = new Map<string, Step>();
  const about = new Map<string, string>();
  for (const child of doc.feature?.children.flatMap((c) => [c, ...(c.rule?.children ?? [])]) ?? []) {
    const { background, scenario } = child as { background?: { steps: readonly Step[] }; scenario?: { id: string; description: string; steps: readonly Step[] } };
    for (const s of [...(background?.steps ?? []), ...(scenario?.steps ?? [])]) written.set(s.id, s);
    if (scenario) about.set(scenario.id, scenario.description.replace(/\s+/g, ' ').trim());
  }
  return compile({ ...doc, uri }, uri, newId).map((p) => ({
    name: p.name, about: about.get(p.astNodeIds[0]) ?? '', tags: p.tags.map((t) => t.name.slice(1)),
    steps: p.steps.map(({ text: phrase, argument, astNodeIds }) => {
      const { keyword, location } = written.get(astNodeIds[0])!;
      if (argument?.dataTable) throw new Error(`Line ${location.line}: tables under a step are not supported. Use a text block`);
      const block = argument?.docString && ` "${argument.docString.content.replace(/["\\]/g, '\\$&')}"`;
      return `${keyword.trim()} ${block ? phrase.replace(/:$/, '') + block : phrase}`;
    }),
  }));
}
