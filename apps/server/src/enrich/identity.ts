/**
 * Finds out who the heroes of found stories are and ties each story to the right person.
 * Namesakes get rows of their own in "heroes": their age, fame and photo must not mix.
 */
import { buildIdentityPrompt, describeEntity, identitySchema, normalizeName, parseIdentity, type Person, type WikidataEntity } from '@xdao/shared';
import { pool } from '../db';
import { generateJson } from '../llm';
import { enrichHero, findPeople } from './wikidata';

export interface StoryHero {
  name: string;
  story: string;
  yearPublic: number | null;
}

/** entity null: Wikidata knows nobody who fits. 'unknown': Wikidata or the model did not answer, nothing may be concluded. */
export type Identity = { entity: WikidataEntity | null } | 'unknown';

/** One question to a model for the whole list. Without its answer nobody is taken: the hero is settled later. */
export async function whoIsWho(heroes: StoryHero[]): Promise<Identity[]> {
  const found = await findPeople(heroes.map((h) => ({ name: h.name, storyYear: h.yearPublic })));

  const asked = heroes.map((_, i) => i).filter((i) => (found[i]?.length ?? 0) > 0);
  const people: Person[] = asked.map((i) => ({ name: heroes[i]!.name, story: heroes[i]!.story, storyYear: heroes[i]!.yearPublic, options: found[i]!.map(describeEntity) }));
  let answers: (number | null | undefined)[] = [];
  if (people.length > 0) {
    try {
      answers = parseIdentity((await generateJson(buildIdentityPrompt(people), identitySchema(), 'hero_identity')).text, people);
    } catch (err) {
      console.error(`[wikidata] тёзок не различил, вернусь к ним позже: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return heroes.map((h, i) => {
    const options = found[i];
    if (!options) return 'unknown';
    if (options.length === 0) return { entity: null };
    const answer = answers[asked.indexOf(i)];
    if (answer === undefined) return 'unknown';
    if (answer === null) console.log(`${new Date().toISOString()} [wikidata] ${h.name}: в Wikidata только тёзки (${options.map(describeEntity).join('; ').slice(0, 160)})`);
    return { entity: answer === null ? null : options[answer]! };
  });
}

export interface HeroRow {
  id: number;
  birthYear: number | null;
  fame: number;
  /** False: neither the age nor the fame is known, and the hero may not be accepted. */
  checked: boolean;
}

/** The row of this very person, made when there is none, with fresh facts. */
export async function heroFor(name: string, identity: Identity): Promise<HeroRow> {
  const norm = normalizeName(name);
  const wikidataId = identity === 'unknown' ? null : (identity.entity?.id ?? null);
  const add = async () => (await pool.query<{ id: number }>('insert into heroes (name, name_norm) values ($1, $2) returning id', [name, norm])).rows[0]!.id;

  if (identity === 'unknown') {
    const { rows } = await pool.query<{ id: number }>('select id from heroes where name_norm = $1 order by id limit 1', [norm]);
    return { id: rows[0]?.id ?? (await add()), birthYear: null, fame: 0, checked: false };
  }

  // The person under any spelling of the name, else a row of this name nobody has been looked up for yet. A row
  // already settled as "not on Wikidata" belongs to somebody else's story, unless this hero is not there either.
  const { rows } = await pool.query<{ id: number }>(
    `select id from heroes
      where ($2::text is not null and wikidata_id = $2) or (name_norm = $1 and wikidata_id is null and ($2::text is null or enriched_at is null))
      order by (wikidata_id is not null) desc, id limit 1`,
    [norm, wikidataId],
  );
  const id = rows[0]?.id ?? (await add());
  try {
    await enrichHero({ id, name }, identity.entity);
  } catch (err) {
    console.error(`[wikidata] ${name}: ${err instanceof Error ? err.message : String(err)}`);
    return { id, birthYear: null, fame: 0, checked: false };
  }
  const facts = await pool.query<{ birth_year: number | null; fame_score: number | null }>('select birth_year, fame_score from heroes where id = $1', [id]);
  return { id, birthYear: facts.rows[0]?.birth_year ?? null, fame: Number(facts.rows[0]?.fame_score ?? 0), checked: true };
}
