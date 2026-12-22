import type { RocketsRepositoryModuleInterface } from '../../../common';
import { ResourceKind } from '../../../domain/interfaces/resource-kind.enum';
import type { RocketsResourceConfig } from '../../../domain/interfaces/rockets-resource.interface';
import type { CrudResource } from '../../../domain/interfaces/rockets-resource-bundle.interface';
import type { ModuleResource } from '../../../domain/interfaces/module-resource.interface';
import type { OperationResource } from '../../../domain/interfaces/operation-resource.interface';
import { createRecordResourceBuilder } from './materialise-record-resource';
import { writesInTransaction } from '../define-resource/record-write-contract';
import { isModuleResource } from '../define-module-resource';
import { isOperationResource } from '../define-operation-resource';
import {
  isCrudResource,
  type ResourceInput,
  type SortedResourceInputs,
} from './app-registration-plan.types';

export function sortResourceInputs(
  resources: ReadonlyArray<ResourceInput>,
  repository?: RocketsRepositoryModuleInterface,
): SortedResourceInputs {
  const { buildRecord, registerSchema } =
    createRecordResourceBuilder(repository);
  const generatedResources: CrudResource[] = [];
  const moduleBundles: ModuleResource[] = [];
  const operationBundles: OperationResource[] = [];
  const manualResources: RocketsResourceConfig[] = [];
  const rollbackWrites = new Map<string, string>();

  const collectGenerated = (bundle: CrudResource): void => {
    registerSchema(bundle);
    generatedResources.push(bundle);
    for (const sub of bundle.subResources ?? []) {
      collectGenerated(sub);
    }
  };

  for (const definition of resources) {
    if ('kind' in definition && definition.kind === ResourceKind.Record) {
      if (writesInTransaction(definition.crud.operations)) {
        rollbackWrites.set(definition.key, definition.name);
      }
      const { generated, actions } = buildRecord(definition);
      collectGenerated(generated);
      if (actions) operationBundles.push(actions);
    } else if (isCrudResource(definition)) {
      collectGenerated(definition);
    } else if (isModuleResource(definition)) {
      moduleBundles.push(definition);
    } else if (isOperationResource(definition)) {
      operationBundles.push(definition);
    } else {
      manualResources.push(definition);
    }
  }

  return {
    generatedResources,
    moduleBundles,
    operationBundles,
    manualResources,
    rollbackWrites,
  };
}
