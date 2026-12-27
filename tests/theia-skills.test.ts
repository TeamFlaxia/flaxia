// Theia SKILL.md parsing and skill registry.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseSkillMarkdown, SkillRegistry, TheiaSkillParseError } from '../src/lib/theia/skills.ts';

const VALID = `---
name: dev-workspace
description: Work in the Alpine workspace
whenToUse: When editing files or running commands
disable-model-invocation: false
user-invocable: true
tools: [run_command, read_file]
---
# Dev workspace

Body text here.
`;

describe('parseSkillMarkdown', () => {
  it('parses frontmatter, quoted values, inline tools and body', () => {
    const skill = parseSkillMarkdown(VALID, 'skills/dev/SKILL.md');
    assert.equal(skill.name, 'dev-workspace');
    assert.equal(skill.description, 'Work in the Alpine workspace');
    assert.equal(skill.whenToUse, 'When editing files or running commands');
    assert.equal(skill.disableModelInvocation, false);
    assert.equal(skill.userInvocable, true);
    assert.deepEqual(skill.tools, ['run_command', 'read_file']);
    assert.match(skill.body, /# Dev workspace/);
    assert.equal(skill.source, 'skills/dev/SKILL.md');
  });

  it('parses block tool lists and defaults booleans', () => {
    const source = `---
name: "search-web"
description: 'Search the web'
tools:
  - search_web
  - "fetch_page"
---
body`;
    const skill = parseSkillMarkdown(source);
    assert.equal(skill.name, 'search-web');
    assert.equal(skill.description, 'Search the web');
    assert.deepEqual(skill.tools, ['search_web', 'fetch_page']);
    assert.equal(skill.disableModelInvocation, false);
    assert.equal(skill.userInvocable, true);
    assert.equal(skill.whenToUse, undefined);
  });

  it('parses explicit boolean flags', () => {
    const source = `---
name: hidden-skill
description: Only for the user
disable-model-invocation: true
user-invocable: false
---
body`;
    const skill = parseSkillMarkdown(source);
    assert.equal(skill.disableModelInvocation, true);
    assert.equal(skill.userInvocable, false);
  });

  it('rejects malformed frontmatter and invalid fields', () => {
    assert.throws(() => parseSkillMarkdown('# no frontmatter'), TheiaSkillParseError);
    assert.throws(() => parseSkillMarkdown('---\nname: x\n'), /missing its closing/);
    assert.throws(
      () => parseSkillMarkdown('---\nname: Bad_Name\ndescription: x\n---\nbody'),
      /Invalid SKILL.md skill name/,
    );
    assert.throws(() => parseSkillMarkdown('---\ndescription: x\n---\nbody'), /requires a name/);
    assert.throws(() => parseSkillMarkdown('---\nname: ok\n---\nbody'), /requires a description/);
    assert.throws(
      () => parseSkillMarkdown('---\nname: ok\ndescription: x\nuser-invocable: maybe\n---\nbody'),
      /must be true or false/,
    );
    assert.throws(
      () => parseSkillMarkdown('---\nname: ok\ndescription: x\nbroken line\n---\nbody'),
      /Invalid SKILL.md frontmatter line/,
    );
  });
});

describe('SkillRegistry', () => {
  it('registers, lists and gets skills without duplicates', () => {
    const registry = new SkillRegistry();
    const skill = parseSkillMarkdown(VALID);
    registry.register(skill);
    assert.equal(registry.get('dev-workspace'), skill);
    assert.deepEqual(
      registry.list().map((entry) => entry.name),
      ['dev-workspace'],
    );
    assert.throws(() => registry.register(skill), /already registered/);
  });

  it('builds a catalog prompt without model-hidden skills', () => {
    const registry = new SkillRegistry();
    registry.register(parseSkillMarkdown(VALID));
    registry.register(
      parseSkillMarkdown(`---
name: user-only
description: Hidden from the model
disable-model-invocation: true
---
body`),
    );
    const prompt = registry.catalogPrompt();
    assert.match(prompt, /dev-workspace: Work in the Alpine workspace/);
    assert.match(prompt, /when to use: When editing files/);
    assert.doesNotMatch(prompt, /user-only/);
    assert.equal(new SkillRegistry().catalogPrompt(), 'No Theia skills are available.');
  });
});
