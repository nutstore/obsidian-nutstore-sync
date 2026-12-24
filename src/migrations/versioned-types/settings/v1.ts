// Fields consumed by the importer for unversioned data.json through 1.6.2.
interface Filter {
	expr: string
	options: { caseSensitive: boolean }
}
export interface SplitFilters {
	exclusionRules?: Filter[]
	inclusionRules?: Filter[]
}
export interface ModuleStateSeed {
	syncModule?: 'enabled' | 'disabled'
	aiModule?: 'enabled' | 'disabled'
}
export interface ManualLogin {
	account: string
	credential: string
}
