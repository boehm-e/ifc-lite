/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edit a roof by footprint (#9296 round 3) as one undo step: the shared create
 * core rebuilds its planes inside `recordModellingEdit`'s atomic commit, so a
 * refusal writes nothing and `Ctrl+Z` restores the previous planes whole. In a
 * shared room the definition is published after commit; a sharing failure is
 * logged without turning an applied edit into a refusal.
 */

import { editFootprintRoofInStore, footprintDefinitionProperties, ROOF_FOOTPRINT_PSET, type RoofFootprintEdit, type FootprintRoofDefinition } from '@ifc-lite/create';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { mutationDenial } from '../mutation-permission.js';
import { modelEditTarget, recordModellingEdit, type ModellingStore } from './mutation-modelling-records.js';

export type RoofEditOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export function editRoofIn(store: ModellingStore, modelId: string, expressId: number, patch: RoofFootprintEdit): RoofEditOutcome {
  const refusal = mutationDenial(store.getState(), modelId);
  if (refusal) return { ok: false, reason: refusal };
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) return { ok: false, reason: `No model loaded for id "${modelId}"` };
  let definition: FootprintRoofDefinition;
  try {
    definition = recordModellingEdit(store, modelId, (_methods, draft) =>
      editFootprintRoofInStore(target.dataStore, draft, expressId, patch));
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  // The edit and undo entry are committed. Sharing can fail independently and
  // must not stop the adapter from remeshing the successfully edited roof.
  try {
    for (const [name, value, type] of footprintDefinitionProperties(definition)) {
      store.getState().mirrorPropertyEdit(modelId, expressId, ROOF_FOOTPRINT_PSET, name, value, type);
    }
  } catch (error) {
    // Keep the local edit successful while making the sharing failure visible.
    // eslint-disable-next-line no-console
    console.warn('[roof] Roof edit committed, but its footprint definition could not be shared:', error);
  }
  return { ok: true };
}

/** New roofs use the same definition as edits, on both the SDK and Model tool paths. */
export function mirrorNewRoofDefinition(state: Pick<ViewerState, 'mirrorPropertyEdit'>, modelId: string, id: number, view: MutablePropertyView): void {
  const definition = view.getForEntity(id).find(pset => pset.name === ROOF_FOOTPRINT_PSET);
  for (const property of definition?.properties ?? []) {
    state.mirrorPropertyEdit(modelId, id, ROOF_FOOTPRINT_PSET, property.name, property.value, property.type);
  }
}
