// Firestore implementation of the zod layer's SchemaEntityCompiler
// contract. Apps wire it once:
//
//   import { bindZodResources } from '@concepta/rockets-core/zod';
//   import { firestoreZodEntityCompiler } from '@concepta/rockets-repository-firestore/zod';
//   export const { zodResource, zodSubResource } =
//     bindZodResources(firestoreZodEntityCompiler);
export { compileEntity, firestoreZodEntityCompiler } from './compile-entity';
export type { CompileEntityOptions } from './compile-entity';
