import {
	getNutstoreNsdavEndpoint,
	type NutstoreEndpointSettings,
} from './nutstore-endpoints'

export function NSAPI(
	settings: NutstoreEndpointSettings,
	name: 'delta' | 'latestDeltaCursor',
) {
	return `${getNutstoreNsdavEndpoint(settings)}/${name}`
}
