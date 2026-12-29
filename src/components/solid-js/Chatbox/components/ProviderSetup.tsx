import { setIcon } from 'obsidian'
import {
	For,
	Show,
	createMemo,
	createSignal,
	createUniqueId,
	onMount,
	untrack,
} from 'solid-js'
import type {
	ChatNutstoreSetupState,
	ChatProviderSetupDraft,
	ProviderSetupState,
} from '~/ai/chat/ui/types'
import { CHATBOX_AI_ICON_ID } from '~/assets/icons/obsidian-nutstore-ai-icon'
import {
	createProviderFromPreset,
	listPresetProviders,
} from '~/ai/catalog/config'
import type { AIModelConfig } from '~/migrations/versioned-types'
import { getProviderDefaultBaseURL } from '~/ai/providers/defaults'
import { PROVIDER_API_FORMAT_OPTIONS } from '~/components/provider-api-formats'
import { isFuzzySubsequenceMatch } from '~/utils/fuzzy-match'
import { t } from '../../i18n'
import { DiscoveredModelsDialog, modelName } from './DiscoveredModelsDialog'

type SetupRoute = 'choice' | 'nutstore' | 'custom'
type CustomStep = 'provider' | 'connection' | 'models' | 'review'
type BusyAction = 'authorizing' | 'fetching' | 'saving'

interface ProviderSetupProps {
	initialDraft?: ChatProviderSetupDraft
	onboarding?: {
		state: ProviderSetupState
		nutstore: ChatNutstoreSetupState
		onStartNutstoreSetup: () => Promise<void>
		onOpenNutstoreAuthorization: () => Promise<void>
		onCancelNutstoreSetup: () => Promise<void>
	}
	onFetchProviderSetupModels: (
		draft: ChatProviderSetupDraft,
	) => Promise<AIModelConfig[]>
	onCreateProviderSetupModel: (
		modelId: string,
		providerApi?: string,
	) => AIModelConfig
	onSaveProviderSetup: (draft: ChatProviderSetupDraft) => Promise<void>
	editor?: {
		onCancel: () => void
		onConfirmCors: () => Promise<boolean>
	}
	// Present on every surface that can edit a discovered/added model.
	onEditModel?: (
		model: AIModelConfig,
		save: (model: AIModelConfig) => boolean,
	) => void
}

function errorMessage(
	error: unknown,
	fallbackKey: Parameters<typeof t>[0],
): string {
	return error instanceof Error && error.message
		? error.message
		: (t(fallbackKey) as string)
}

function providerInitial(name: string) {
	return Array.from(name.trim())[0]?.toLocaleUpperCase() || '?'
}

function NutstoreAiLogo() {
	let logoEl: HTMLSpanElement | undefined
	onMount(() => {
		if (logoEl) setIcon(logoEl, CHATBOX_AI_ICON_ID)
	})
	return (
		<span
			ref={logoEl}
			class=":uno: ns-provider-stepper__nutstore-logo flex items-center justify-center"
			aria-hidden="true"
		/>
	)
}

export function ProviderSetup(props: ProviderSetupProps) {
	const editor = untrack(() => props.editor)
	let rootEl: HTMLElement | undefined
	const titleId = createUniqueId()
	const descriptionId = createUniqueId()
	const presetProviders = listPresetProviders()
	const existingDraft = props.initialDraft
	const existingConnectionReady = !!(
		existingDraft?.name.trim() &&
		existingDraft.apiKey.trim() &&
		(existingDraft.api?.trim() || getProviderDefaultBaseURL(existingDraft.npm))
	)
	const initialCustomStep: CustomStep = editor
		? existingDraft
			? 'connection'
			: 'provider'
		: existingConnectionReady
			? 'models'
			: 'connection'

	// Editing an existing provider skips the choice step, so it must not be counted.
	const customStartsFromChoice = !(existingDraft || editor)

	const [route, setRoute] = createSignal<SetupRoute>(
		existingDraft || editor ? 'custom' : 'choice',
	)
	const [customStep, setCustomStep] =
		createSignal<CustomStep>(initialCustomStep)
	const [name, setName] = createSignal(existingDraft?.name ?? '')
	const [env, setEnv] = createSignal(existingDraft?.env ?? [])
	const [doc, setDoc] = createSignal(existingDraft?.doc ?? '')
	const [npm, setNpm] = createSignal(
		existingDraft?.npm ?? PROVIDER_API_FORMAT_OPTIONS[0].value,
	)
	const [api, setApi] = createSignal(existingDraft?.api ?? '')
	const [apiKey, setApiKey] = createSignal(existingDraft?.apiKey ?? '')
	const [allowBrowserCors, setAllowBrowserCors] = createSignal(
		existingDraft?.allowBrowserCors ?? false,
	)
	const [models, setModels] = createSignal<Record<string, AIModelConfig>>(
		existingDraft?.models ?? {},
	)
	const [discoveredModels, setDiscoveredModels] = createSignal<AIModelConfig[]>(
		[],
	)
	const [pickerOpen, setPickerOpen] = createSignal(false)
	const [providerSearch, setProviderSearch] = createSignal('')
	const [manualModelId, setManualModelId] = createSignal('')
	const [busyAction, setBusyAction] = createSignal<BusyAction>()
	const [error, setError] = createSignal<string>()

	const isExistingProvider = () => !!existingDraft?.existingProviderId
	const isBusy = () => busyAction() !== undefined
	const selectedModelList = createMemo(() =>
		Object.values(models()).sort((left, right) =>
			left.id.localeCompare(right.id, undefined, { numeric: true }),
		),
	)
	const filteredPresetProviders = createMemo(() => {
		const query = providerSearch()
		if (!query.trim()) return presetProviders
		return presetProviders.filter(
			(provider) =>
				isFuzzySubsequenceMatch(query, provider.name) ||
				isFuzzySubsequenceMatch(query, provider.id),
		)
	})
	const apiFormatOptions = createMemo(() => {
		const options: Array<{ value: string; label: string }> =
			PROVIDER_API_FORMAT_OPTIONS.map((option) => ({
				value: option.value,
				label: t(option.labelKey),
			}))
		if (!options.some((option) => option.value === npm())) {
			options.push({
				value: npm(),
				label: t('settings.ai.provider.apiFormat.other', { npm: npm() }),
			})
		}
		return options
	})
	const stepItems = createMemo(() => {
		if (route() === 'choice') {
			return [
				t('chatbox.setup.steps.choose'),
				t('chatbox.setup.steps.connection'),
				t('chatbox.setup.steps.models'),
				t('chatbox.setup.steps.ready'),
			]
		}
		if (route() === 'nutstore') {
			return [
				t('chatbox.setup.steps.choose'),
				t('chatbox.setup.steps.authorize'),
			]
		}
		return [
			...(customStartsFromChoice ? [t('chatbox.setup.steps.choose')] : []),
			t('chatbox.setup.steps.provider'),
			t('chatbox.setup.steps.connection'),
			t('chatbox.setup.steps.models'),
			t('chatbox.setup.steps.ready'),
		]
	})
	const currentStep = createMemo(() => {
		if (route() === 'choice') return 0
		if (route() === 'nutstore') return 1
		// Custom steps are offset by the completed "choose" step when reached from choice.
		const offset = customStartsFromChoice ? 1 : 0
		if (customStep() === 'provider') return offset
		if (customStep() === 'connection') return offset + 1
		if (customStep() === 'models') return offset + 2
		return offset + 3
	})
	const title = createMemo(() => {
		if (route() === 'choice') return t('chatbox.setup.choice.title')
		if (route() === 'nutstore') return t('chatbox.setup.nutstore.title')
		if (customStep() === 'provider') {
			return t('chatbox.setup.custom.providerTitle')
		}
		if (customStep() === 'connection') {
			return t('chatbox.setup.custom.connectionTitle')
		}
		if (customStep() === 'models') {
			return t('chatbox.setup.custom.modelsTitle')
		}
		return t(
			props.editor
				? 'chatbox.setup.custom.editorReviewTitle'
				: 'chatbox.setup.custom.reviewTitle',
		)
	})
	const continuedProviderName = () => {
		const state = props.onboarding?.state
		return state?.kind === 'no-model' ? state.providerName : undefined
	}

	function clearError() {
		setError(undefined)
	}

	function chooseCustomProvider() {
		clearError()
		setRoute('custom')
		setProviderSearch('')
		setCustomStep(isExistingProvider() ? initialCustomStep : 'provider')
	}

	function chooseNutstore() {
		clearError()
		setRoute('nutstore')
	}

	function applyCustomDraft(draft: ChatProviderSetupDraft) {
		setEnv(draft.env ?? [])
		setDoc(draft.doc ?? '')
		setName(draft.name)
		setNpm(draft.npm)
		setApi(draft.api ?? '')
		setApiKey(draft.apiKey)
		setAllowBrowserCors(draft.allowBrowserCors)
		setModels(draft.models)
		setDiscoveredModels([])
		setPickerOpen(false)
		setManualModelId('')
		setCustomStep('connection')
	}

	function choosePresetProvider(presetId: string) {
		const preset = presetProviders.find((provider) => provider.id === presetId)
		if (!preset) return
		clearError()
		const provider = createProviderFromPreset(preset, '')
		applyCustomDraft({
			env: provider.env,
			doc: provider.doc,
			name: provider.name,
			npm: provider.npm,
			api: provider.api,
			apiKey: provider.apiKey,
			allowBrowserCors: provider.allowBrowserCors ?? false,
			models: provider.models,
		})
	}

	function chooseManualProvider() {
		clearError()
		applyCustomDraft({
			name: '',
			npm: PROVIDER_API_FORMAT_OPTIONS[0].value,
			apiKey: '',
			allowBrowserCors: false,
			models: {},
		})
	}

	function snapshotDraft(): ChatProviderSetupDraft {
		return {
			existingProviderId: existingDraft?.existingProviderId,
			env: env(),
			doc: doc(),
			name: name().trim(),
			npm: npm(),
			api: api().trim() || undefined,
			apiKey: apiKey().trim(),
			allowBrowserCors: allowBrowserCors(),
			models: models(),
		}
	}

	function validateConnection() {
		if (!name().trim() && (!props.editor || !isExistingProvider())) {
			setError(String(t('chatbox.setup.errors.nameRequired')))
			return false
		}
		if (!props.editor && !apiKey().trim()) {
			setError(String(t('chatbox.errors.apiKeyRequired')))
			return false
		}
		if (!props.editor && !api().trim() && !getProviderDefaultBaseURL(npm())) {
			setError(String(t('chatbox.errors.providerBaseUrlRequired')))
			return false
		}
		clearError()
		return true
	}

	function continueToModels() {
		if (!validateConnection()) return
		setCustomStep('models')
	}

	async function fetchModels() {
		if (!validateConnection() || isBusy()) return
		setBusyAction('fetching')
		clearError()
		try {
			const discovered = await props.onFetchProviderSetupModels(snapshotDraft())
			setDiscoveredModels(discovered)
			if (discovered.length === 0) {
				setPickerOpen(false)
				setError(String(t('chatbox.setup.custom.noModelsFound')))
			} else {
				setPickerOpen(true)
			}
		} catch (cause) {
			setError(errorMessage(cause, 'chatbox.setup.errors.fetchFailed'))
		} finally {
			setBusyAction(undefined)
		}
	}

	function addDiscoveredModels(selected: AIModelConfig[]) {
		setModels((current) => ({
			...current,
			...Object.fromEntries(selected.map((model) => [model.id, model])),
		}))
		setPickerOpen(false)
		clearError()
	}

	function addManualModel() {
		const modelId = manualModelId().trim()
		if (!modelId) {
			setError(String(t('settings.ai.errors.emptyModelId')))
			return
		}
		if (models()[modelId]) {
			setError(String(t('settings.ai.errors.duplicateModelId')))
			return
		}
		const model = props.onCreateProviderSetupModel(modelId, api())
		setModels((current) => ({ ...current, [model.id]: model }))
		setManualModelId('')
		clearError()
	}

	function removeModel(modelId: string) {
		setModels((current) => {
			const { [modelId]: _removed, ...remaining } = current
			return remaining
		})
	}

	function continueToReview() {
		if (!props.editor && selectedModelList().length === 0) {
			setError(String(t('chatbox.setup.errors.modelRequired')))
			return
		}
		clearError()
		setCustomStep('review')
	}

	async function saveProvider() {
		if (isBusy()) return
		setBusyAction('saving')
		clearError()
		try {
			await props.onSaveProviderSetup(snapshotDraft())
		} catch (cause) {
			setError(errorMessage(cause, 'chatbox.setup.errors.saveFailed'))
		} finally {
			setBusyAction(undefined)
		}
	}

	async function startNutstoreSetup() {
		if (isBusy()) return
		setBusyAction('authorizing')
		clearError()
		try {
			await props.onboarding?.onStartNutstoreSetup()
		} catch (cause) {
			setError(errorMessage(cause, 'chatbox.setup.errors.authorizationFailed'))
		} finally {
			setBusyAction(undefined)
		}
	}

	async function openNutstoreAuthorization() {
		if (isBusy()) return
		clearError()
		try {
			await props.onboarding?.onOpenNutstoreAuthorization()
		} catch (cause) {
			setError(errorMessage(cause, 'chatbox.setup.errors.authorizationFailed'))
		}
	}

	async function returnFromNutstore() {
		if (isBusy()) return
		if (props.onboarding?.nutstore.status === 'authorizing') {
			setBusyAction('authorizing')
			try {
				await props.onboarding.onCancelNutstoreSetup()
			} catch (cause) {
				setError(
					errorMessage(cause, 'chatbox.setup.errors.cancelAuthorizationFailed'),
				)
				return
			} finally {
				setBusyAction(undefined)
			}
		}
		clearError()
		setRoute('choice')
	}

	function backFromCustomStep() {
		clearError()
		if (customStep() === 'review') {
			setCustomStep('models')
			return
		}
		if (customStep() === 'models') {
			setCustomStep('connection')
			return
		}
		if (customStep() === 'connection' && !isExistingProvider()) {
			setCustomStep('provider')
			return
		}
		if (props.editor) props.editor.onCancel()
		else setRoute('choice')
	}

	async function changeCors(input: HTMLInputElement) {
		const enabled = input.checked
		if (enabled && props.editor && !(await props.editor.onConfirmCors())) {
			input.checked = false
			return
		}
		setAllowBrowserCors(enabled)
	}

	function editModel(model: AIModelConfig) {
		props.onEditModel?.(model, (saved) => {
			if (saved.id !== model.id && untrack(() => models()[saved.id])) {
				setError(String(t('settings.ai.errors.duplicateModelId')))
				return false
			}
			setModels((current) => {
				const { [model.id]: _previous, ...remaining } = current
				return { ...remaining, [saved.id]: saved }
			})
			clearError()
			return true
		})
	}

	return (
		<section
			ref={rootEl}
			class="ns-provider-stepper"
			classList={{
				'is-provider-picker':
					route() === 'custom' && customStep() === 'provider',
				'is-custom-detail':
					route() === 'custom' &&
					(customStep() === 'connection' ||
						customStep() === 'models' ||
						customStep() === 'review'),
			}}
			aria-labelledby={titleId}
			aria-describedby={continuedProviderName() ? descriptionId : undefined}
		>
			<div class="ns-provider-stepper__shell">
				<header class=":uno: ns-provider-stepper__heading flex flex-col gap-1.5 mb-[1.15rem]">
					<h1
						id={titleId}
						class=":uno: ns-provider-stepper__title max-w-[42rem] m-0 text-[var(--text-normal)] text-[24px] font-semibold tracking-[-0.025em] leading-[1.4] break-words"
					>
						{title()}
					</h1>
					<Show when={continuedProviderName()}>
						{(providerName) => (
							<p
								id={descriptionId}
								class=":uno: ns-provider-stepper__description max-w-[43rem] m-0 text-[var(--text-muted)] text-size-[var(--font-ui-small)] leading-[1.65] break-words"
							>
								{t('chatbox.setup.continueEyebrow', {
									provider: providerName(),
								})}
							</p>
						)}
					</Show>
				</header>

				<ol
					class=":uno: ns-provider-stepper__progress flex items-center gap-3 m-0 mb-4 p-0 list-none"
					aria-label={t('chatbox.setup.progressLabel')}
				>
					<For each={stepItems()}>
						{(step, index) => {
							const state = () => {
								if (index() < currentStep()) return 'complete'
								if (index() === currentStep()) return 'current'
								return 'upcoming'
							}
							return (
								<li
									class={`:uno: ns-provider-stepper__progress-item is-${state()} relative flex flex-[0_1_auto] items-center gap-1.75 min-w-0 py-2 text-[var(--text-faint)] text-[11px] font-semibold leading-[1.3]`}
									aria-current={state() === 'current' ? 'step' : undefined}
								>
									<span class=":uno: ns-provider-stepper__progress-index z-1 inline-flex shrink-0 items-center justify-center w-[22px] h-[22px] border border-solid border-[var(--background-modifier-border)] rounded-full bg-[var(--background-primary)] text-[11px] font-bold">
										<Show when={state() === 'complete'} fallback={index() + 1}>
											<span class=":uno: i-lucide-check size-3.5" />
										</Show>
									</span>
									<span class=":uno: ns-provider-stepper__progress-label z-1 pr-1 whitespace-normal">
										{step}
									</span>
								</li>
							)
						}}
					</For>
				</ol>

				<div class="ns-provider-stepper__panel">
					<Show when={route() === 'choice'}>
						<div class=":uno: ns-provider-stepper__choices grid grid-cols-1 gap-3">
							<button
								type="button"
								class="ns-provider-stepper__choice"
								data-provider-setup-choice="nutstore"
								onClick={chooseNutstore}
							>
								<span class="ns-provider-stepper__choice-icon">
									<NutstoreAiLogo />
								</span>
								<span class=":uno: flex flex-1 flex-col gap-1.5 min-w-0">
									<span class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-medium)] font-semibold leading-[1.35]">
										{t('chatbox.setup.choice.nutstoreTitle')}
									</span>
									<span class=":uno: text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.55] break-words">
										{t('chatbox.setup.choice.nutstoreDescription')}
									</span>
								</span>
							</button>
							<button
								type="button"
								class="ns-provider-stepper__choice"
								data-provider-setup-choice="custom"
								onClick={chooseCustomProvider}
							>
								<span class="ns-provider-stepper__choice-icon">
									<span class=":uno: i-lucide-sliders-horizontal size-5" />
								</span>
								<span class=":uno: flex flex-1 flex-col gap-1.5 min-w-0">
									<span class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-medium)] font-semibold leading-[1.35]">
										{t('chatbox.setup.choice.customTitle')}
									</span>
									<span class=":uno: text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.55] break-words">
										{t('chatbox.setup.choice.customDescription')}
									</span>
								</span>
								<span class=":uno: i-lucide-arrow-right size-4 shrink-0 mt-2 text-[var(--text-faint)]" />
							</button>
						</div>
					</Show>

					<Show when={route() === 'nutstore'}>
						<div class=":uno: flex flex-col items-center gap-4 text-center">
							<div class="ns-provider-stepper__hero-icon">
								<NutstoreAiLogo />
							</div>
							<Show
								when={props.onboarding?.nutstore.status === 'authorizing'}
								fallback={
									<>
										<div class=":uno: ns-provider-stepper__copy flex flex-col items-center gap-3 max-w-[34rem]">
											<p>{t('chatbox.setup.nutstore.idleDescription')}</p>
											<ul class="ns-provider-stepper__benefits">
												<li>{t('chatbox.setup.nutstore.benefitAccount')}</li>
												<li>{t('chatbox.setup.nutstore.benefitModels')}</li>
												<li>{t('chatbox.setup.nutstore.benefitBilling')}</li>
											</ul>
										</div>
										<div class=":uno: ns-provider-stepper__actions flex items-center justify-end gap-2 w-full mt-0.5">
											<button
												type="button"
												class="ns-provider-stepper__button is-secondary"
												disabled={isBusy()}
												onClick={() => void returnFromNutstore()}
											>
												{t('chatbox.setup.actions.back')}
											</button>
											<button
												type="button"
												class="mod-cta ns-provider-stepper__button"
												disabled={isBusy()}
												onClick={() => void startNutstoreSetup()}
											>
												<span class=":uno: i-lucide-external-link size-4" />
												{busyAction() === 'authorizing'
													? t('chatbox.setup.nutstore.starting')
													: t('chatbox.setup.nutstore.authorize')}
											</button>
										</div>
									</>
								}
							>
								<div class=":uno: ns-provider-stepper__copy flex flex-col items-center gap-3 max-w-[34rem]">
									<div class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-medium)] font-bold">
										{t('chatbox.setup.nutstore.waitingTitle')}
									</div>
									<p>{t('chatbox.setup.nutstore.waitingDescription')}</p>
									<div
										class=":uno: ns-provider-stepper__code flex flex-col gap-1 min-w-[min(100%,16rem)] px-4 py-3 rounded-[var(--radius-l)]"
										aria-live="polite"
									>
										<span class=":uno: text-[var(--text-muted)] text-[11px] font-semibold">
											{t('chatbox.setup.nutstore.codeLabel')}
										</span>
										<strong class=":uno: text-[var(--text-normal)] font-mono text-[clamp(1.05rem,3vw,1.35rem)] tracking-[0.16em] leading-[1.3] break-words">
											{props.onboarding?.nutstore.userCode}
										</strong>
									</div>
									<div class=":uno: ns-provider-stepper__actions flex items-center justify-end gap-2 w-full mt-0.5">
										<button
											type="button"
											class="ns-provider-stepper__button is-secondary"
											disabled={isBusy()}
											onClick={() => void returnFromNutstore()}
										>
											{t('chatbox.setup.nutstore.cancel')}
										</button>
										<button
											type="button"
											class="mod-cta ns-provider-stepper__button"
											disabled={isBusy()}
											onClick={() => void openNutstoreAuthorization()}
										>
											<span class=":uno: i-lucide-external-link size-4" />
											{t('chatbox.setup.nutstore.openPage')}
										</button>
									</div>
								</div>
							</Show>
						</div>
					</Show>

					<Show when={route() === 'custom' && customStep() === 'provider'}>
						<div class=":uno: ns-provider-stepper__provider-picker flex flex-col gap-2.5">
							<label class=":uno: ns-provider-stepper__provider-search relative block text-[var(--text-faint)]">
								<span
									class=":uno: i-lucide-search size-3.5 absolute top-1/2 left-3 z-1 -translate-y-1/2 text-[var(--text-faint)] pointer-events-none"
									aria-hidden="true"
								/>
								<input
									type="search"
									value={providerSearch()}
									autocomplete="off"
									spellcheck={false}
									placeholder={t('chatbox.setup.custom.searchProviders')}
									aria-label={t('chatbox.setup.custom.searchProviders')}
									onInput={(event) =>
										setProviderSearch(event.currentTarget.value)
									}
								/>
							</label>

							<div class=":uno: ns-provider-stepper__provider-options grid grid-cols-2 gap-2 overflow-y-auto overscroll-contain pr-1">
								<button
									type="button"
									class="ns-provider-stepper__provider-option"
									data-provider-preset="custom"
									onClick={chooseManualProvider}
								>
									<span
										class="ns-provider-stepper__provider-avatar"
										aria-hidden="true"
									>
										<span class=":uno: i-lucide-sliders-horizontal size-4" />
									</span>
									<span class=":uno: flex flex-1 flex-col gap-0.5 min-w-0">
										<strong class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-smaller)] font-semibold leading-[1.35] break-words">
											{t('chatbox.setup.custom.manualTitle')}
										</strong>
										<span class=":uno: text-[var(--text-faint)] text-[11px] leading-[1.4] break-words">
											{t('chatbox.setup.custom.manualDescription')}
										</span>
									</span>
									<span class=":uno: i-lucide-arrow-right size-4" />
								</button>
								<For each={filteredPresetProviders()}>
									{(preset) => (
										<button
											type="button"
											class="ns-provider-stepper__provider-option"
											data-provider-preset={preset.id}
											onClick={() => choosePresetProvider(preset.id)}
										>
											<span
												class="ns-provider-stepper__provider-avatar"
												aria-hidden="true"
											>
												{providerInitial(preset.name)}
											</span>
											<span class=":uno: flex flex-1 flex-col gap-0.5 min-w-0">
												<strong class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-smaller)] font-semibold leading-[1.35] break-words">
													{preset.name}
												</strong>
												<span class=":uno: text-[var(--text-faint)] text-[11px] leading-[1.4] break-words">
													{t('chatbox.setup.custom.presetModelCount', {
														count: Object.keys(preset.models).length,
													})}
												</span>
											</span>
											<span class=":uno: i-lucide-arrow-right size-4" />
										</button>
									)}
								</For>
								<Show when={filteredPresetProviders().length === 0}>
									<p class=":uno: col-span-full m-0 p-4 border border-dashed border-[var(--background-modifier-border)] rounded-[var(--radius-m)] text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.5] text-center">
										{t('chatbox.setup.custom.noProviderResults')}
									</p>
								</Show>
							</div>

							<div class=":uno: ns-provider-stepper__actions flex items-center justify-end gap-2 w-full mt-0.5">
								<button
									type="button"
									class="ns-provider-stepper__button is-secondary"
									onClick={backFromCustomStep}
								>
									{t('chatbox.setup.actions.back')}
								</button>
							</div>
						</div>
					</Show>

					<Show when={route() === 'custom' && customStep() === 'connection'}>
						<form
							class=":uno: ns-provider-stepper__form flex flex-col gap-3.5"
							onSubmit={(event) => {
								event.preventDefault()
								continueToModels()
							}}
						>
							<div class=":uno: ns-provider-stepper__detail-content flex flex-1 flex-col gap-3.5 min-h-0 overflow-y-auto overscroll-contain">
								<label class=":uno: ns-provider-stepper__field flex flex-col gap-1.5">
									<span class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] font-semibold leading-[1.35]">
										{t('chatbox.setup.custom.nameLabel')}
									</span>
									<input
										type="text"
										value={name()}
										autocomplete="off"
										placeholder={t('chatbox.setup.custom.namePlaceholder')}
										onInput={(event) => setName(event.currentTarget.value)}
									/>
									<span class=":uno: text-[var(--text-muted)] text-[11px] leading-[1.45] break-words">
										{t('chatbox.setup.custom.nameHint')}
									</span>
								</label>

								<label class=":uno: ns-provider-stepper__field flex flex-col gap-1.5">
									<span class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] font-semibold leading-[1.35]">
										{t('chatbox.setup.custom.apiFormatLabel')}
									</span>
									<select
										value={npm()}
										onChange={(event) => setNpm(event.currentTarget.value)}
									>
										<For each={apiFormatOptions()}>
											{(option) => (
												<option value={option.value}>{option.label}</option>
											)}
										</For>
									</select>
									<span class=":uno: text-[var(--text-muted)] text-[11px] leading-[1.45] break-words">
										{t('chatbox.setup.custom.apiFormatHint')}
									</span>
								</label>

								<label class=":uno: ns-provider-stepper__field flex flex-col gap-1.5">
									<span class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] font-semibold leading-[1.35]">
										{t('chatbox.setup.custom.baseUrlLabel')}
									</span>
									<input
										type="url"
										value={api()}
										autocomplete="off"
										spellcheck={false}
										placeholder={
											getProviderDefaultBaseURL(npm()) ||
											'https://api.example.com/v1'
										}
										onInput={(event) => setApi(event.currentTarget.value)}
									/>
									<span class=":uno: text-[var(--text-muted)] text-[11px] leading-[1.45] break-words">
										{t('chatbox.setup.custom.baseUrlHint')}
									</span>
								</label>

								<label class=":uno: ns-provider-stepper__field flex flex-col gap-1.5">
									<span class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] font-semibold leading-[1.35]">
										{t('chatbox.setup.custom.apiKeyLabel')}
									</span>
									<input
										type="password"
										value={apiKey()}
										autocomplete="off"
										placeholder={t('chatbox.setup.custom.apiKeyPlaceholder')}
										onInput={(event) => setApiKey(event.currentTarget.value)}
									/>
									<span class=":uno: text-[var(--text-muted)] text-[11px] leading-[1.45] break-words">
										{t('chatbox.setup.custom.apiKeyHint')}
									</span>
								</label>

								<label class=":uno: ns-provider-stepper__surface flex items-start gap-2 px-3 py-2.5 cursor-pointer">
									<input
										type="checkbox"
										class=":uno: shrink-0 mt-0.5"
										checked={allowBrowserCors()}
										onChange={(event) => void changeCors(event.currentTarget)}
									/>
									<span class=":uno: flex flex-col gap-0.5 min-w-0">
										<strong class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-smaller)] leading-[1.35]">
											{t('chatbox.setup.custom.corsLabel')}
										</strong>
										<span class=":uno: text-[var(--text-muted)] text-[11px] leading-[1.45]">
											{t('chatbox.setup.custom.corsHint')}
										</span>
									</span>
								</label>
							</div>
							<div class=":uno: ns-provider-stepper__actions flex items-center justify-end gap-2 w-full mt-0.5">
								<button
									type="button"
									class="ns-provider-stepper__button is-secondary"
									onClick={backFromCustomStep}
								>
									{t('chatbox.setup.actions.back')}
								</button>
								<button
									type="submit"
									class="mod-cta ns-provider-stepper__button"
								>
									{t('chatbox.setup.actions.continue')}
									<span class=":uno: i-lucide-arrow-right size-4" />
								</button>
							</div>
						</form>
					</Show>

					<Show when={route() === 'custom' && customStep() === 'models'}>
						<div class=":uno: ns-provider-stepper__models flex flex-col gap-3.5">
							<div class=":uno: ns-provider-stepper__detail-content flex flex-1 flex-col gap-3.5 min-h-0 overflow-y-auto overscroll-contain">
								<div class=":uno: ns-provider-stepper__model-toolbar ns-provider-stepper__copy flex items-start justify-between gap-3">
									<div class=":uno: flex flex-col gap-1">
										<div class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] font-semibold leading-[1.35]">
											{t('chatbox.setup.custom.availableModelsTitle')}
										</div>
										<p>{t('chatbox.setup.custom.availableModelsHint')}</p>
									</div>
									<button
										type="button"
										class="ns-provider-stepper__button is-secondary"
										disabled={isBusy()}
										onClick={() => void fetchModels()}
									>
										<span class=":uno: i-lucide-refresh-cw size-4" />
										{busyAction() === 'fetching'
											? t('chatbox.setup.custom.fetching')
											: t('chatbox.setup.custom.fetchModels')}
									</button>
								</div>

								<Show when={pickerOpen() && rootEl}>
									<DiscoveredModelsDialog
										models={discoveredModels()}
										isAdded={(modelId) => !!models()[modelId]}
										mountEl={rootEl!}
										onAdd={addDiscoveredModels}
										onClose={() => setPickerOpen(false)}
									/>
								</Show>

								<div class=":uno: ns-provider-stepper__copy flex flex-col gap-1.5">
									<div class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] font-semibold leading-[1.35]">
										{t('chatbox.setup.custom.manualModelTitle')}
									</div>
									<p>{t('chatbox.setup.custom.manualModelHint')}</p>
									<div class=":uno: ns-provider-stepper__inline-form grid grid-cols-[minmax(0,1fr)_auto] gap-2">
										<input
											type="text"
											value={manualModelId()}
											autocomplete="off"
											spellcheck={false}
											placeholder={t(
												'chatbox.setup.custom.manualModelPlaceholder',
											)}
											onInput={(event) =>
												setManualModelId(event.currentTarget.value)
											}
											onKeyDown={(event) => {
												if (event.key === 'Enter') {
													event.preventDefault()
													addManualModel()
												}
											}}
										/>
										<button
											type="button"
											class="ns-provider-stepper__button is-secondary"
											onClick={addManualModel}
										>
											{t('chatbox.setup.custom.addModel')}
										</button>
									</div>
								</div>

								<div class=":uno: ns-provider-stepper__selected-models ns-provider-stepper__copy flex flex-col gap-1.5">
									<div class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] font-semibold leading-[1.35]">
										{t('chatbox.setup.custom.selectedModelsTitle', {
											count: selectedModelList().length,
										})}
									</div>
									<Show
										when={selectedModelList().length > 0}
										fallback={
											<p>{t('chatbox.setup.custom.selectedModelsEmpty')}</p>
										}
									>
										<ul class=":uno: grid gap-1.5 max-h-72 overflow-y-auto overscroll-contain m-0 p-0 pr-1 list-none">
											<For each={selectedModelList()}>
												{(model) => (
													<li class=":uno: ns-provider-stepper__surface flex items-center justify-between gap-2.5 px-2.5 py-2">
														<span class=":uno: flex flex-col flex-auto gap-0.5 min-w-0">
															<div class=":uno: flex flex-wrap items-center gap-1 min-w-0">
																<strong class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-smaller)] font-semibold leading-[1.35] break-words">
																	{modelName(model)}
																</strong>
																<For each={model.modalities.input}>
																	{(modality) => (
																		<span class=":uno: px-1.5 py-px border border-solid border-[var(--background-modifier-border)] rounded-full text-[var(--text-muted)] text-[11px] leading-[1.4]">
																			{modality}
																		</span>
																	)}
																</For>
															</div>
															<span class=":uno: text-[var(--text-faint)] font-mono text-[11px] leading-[1.35] break-words">
																{model.id}
															</span>
														</span>
														<Show when={props.onEditModel}>
															<button
																type="button"
																onClick={() => editModel(model)}
															>
																{t('settings.ai.modals.model.edit')}
															</button>
														</Show>
														<button
															type="button"
															aria-label={t(
																'chatbox.setup.custom.removeModel',
																{
																	model: modelName(model),
																},
															)}
															onClick={() => removeModel(model.id)}
														>
															<span class=":uno: i-lucide-x size-4" />
														</button>
													</li>
												)}
											</For>
										</ul>
									</Show>
								</div>
							</div>
							<div class=":uno: ns-provider-stepper__actions flex items-center justify-end gap-2 w-full mt-0.5">
								<button
									type="button"
									class="ns-provider-stepper__button is-secondary"
									onClick={backFromCustomStep}
								>
									{t('chatbox.setup.actions.back')}
								</button>
								<button
									type="button"
									class="mod-cta ns-provider-stepper__button"
									onClick={continueToReview}
								>
									{t('chatbox.setup.actions.review')}
									<span class=":uno: i-lucide-arrow-right size-4" />
								</button>
							</div>
						</div>
					</Show>

					<Show when={route() === 'custom' && customStep() === 'review'}>
						<div class=":uno: flex flex-1 flex-col gap-3.5 min-h-0 overflow-y-auto overscroll-contain">
							<dl class=":uno: ns-provider-stepper__summary grid grid-cols-2 gap-2.5 m-0">
								<div class=":uno: ns-provider-stepper__surface flex flex-col gap-1 min-w-0 px-3 py-2.5">
									<dt>{t('chatbox.setup.custom.reviewProvider')}</dt>
									<dd>{name()}</dd>
								</div>
								<div class=":uno: ns-provider-stepper__surface flex flex-col gap-1 min-w-0 px-3 py-2.5">
									<dt>{t('chatbox.setup.custom.reviewApiFormat')}</dt>
									<dd>
										{apiFormatOptions().find((option) => option.value === npm())
											?.label || npm()}
									</dd>
								</div>
								<div class=":uno: ns-provider-stepper__surface flex flex-col gap-1 min-w-0 px-3 py-2.5">
									<dt>{t('chatbox.setup.custom.reviewEndpoint')}</dt>
									<dd>
										{api().trim() ||
											getProviderDefaultBaseURL(npm()) ||
											t('settings.ai.providers.defaultEndpoint')}
									</dd>
								</div>
								<div class=":uno: ns-provider-stepper__surface flex flex-col gap-1 min-w-0 px-3 py-2.5">
									<dt>{t('chatbox.setup.custom.reviewModels')}</dt>
									<dd>
										{selectedModelList()
											.map((model) => modelName(model))
											.join(' · ')}
									</dd>
								</div>
							</dl>
							<Show when={!props.editor}>
								<div class=":uno: ns-provider-stepper__review-note flex items-start gap-2 mt-3 px-3 py-2.5 rounded-[var(--radius-m)] text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.5]">
									<span class=":uno: i-lucide-circle-check-big size-4 shrink-0 text-[var(--color-green)]" />
									<span>{t('chatbox.setup.custom.reviewHint')}</span>
								</div>
							</Show>
						</div>

						<div class=":uno: ns-provider-stepper__actions flex items-center justify-end gap-2 w-full mt-0.5">
							<button
								type="button"
								class="ns-provider-stepper__button is-secondary"
								disabled={isBusy()}
								onClick={backFromCustomStep}
							>
								{t('chatbox.setup.actions.back')}
							</button>
							<button
								type="button"
								class="mod-cta ns-provider-stepper__button"
								disabled={isBusy()}
								onClick={() => void saveProvider()}
							>
								<span class=":uno: i-lucide-sparkles size-4" />
								{busyAction() === 'saving'
									? t('chatbox.setup.actions.saving')
									: props.editor
										? t('settings.filters.save')
										: t('chatbox.setup.actions.finish')}
							</button>
						</div>
					</Show>

					<Show when={error()}>
						{(message) => (
							<div
								class=":uno: ns-provider-stepper__error flex items-start gap-2 mt-3 px-3 py-2.5 rounded-[var(--radius-m)] text-[var(--text-error)] text-size-[var(--font-ui-smaller)] leading-[1.5] break-words"
								role="alert"
							>
								<span class=":uno: i-lucide-circle-alert size-4 shrink-0" />
								<span>{message()}</span>
							</div>
						)}
					</Show>
				</div>
			</div>
		</section>
	)
}
