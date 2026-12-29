import { createMount, type MountController, type MountOptions } from '../mount'
import ConflictResolver from './ConflictResolver'
import type { ConflictResolverProps } from './types'

export type ConflictResolverController = MountController<ConflictResolverProps>

export type * from './types'

export function mountConflictResolver(
	el: Element,
	props: ConflictResolverProps,
	options: MountOptions = { updateMode: 'replace' },
): ConflictResolverController {
	return createMount(ConflictResolver, el, props, options)
}
