import { cloneDeep } from 'es-toolkit/compat'
import { Modal, Notice, Setting, type TextComponent } from 'obsidian'
import { resolvePresetModel } from '~/ai/catalog/fetch-models'
import type { AIModelConfig } from '~/migrations/versioned-types'
import {
	applyObsidianModalMountTarget,
	type ChatModalMountTarget,
} from '~/ai/chat/ui/modal-mount'
import i18n from '~/i18n'
import { addClassTokens, toggleClassTokens } from '~/utils/class-tokens'
import logger from '~/utils/logger'
import { formatTokenCount, parseTokenCount } from '~/utils/token-format'
import type NutstorePlugin from '..'

interface ModelEditorOptions {
	findPresetOnSave?: boolean
	presetProviderApi?: string
	modalMountTarget?: ChatModalMountTarget
}

const INPUT_MODALITY_OPTIONS: AIModelConfig['modalities']['input'] = [
	'text',
	'image',
	'pdf',
	'video',
	'audio',
	'file',
]

export default class ModelEditorModal extends Modal {
	private draft: AIModelConfig
	private lastMatchedModelId?: string
	private updateInputModalityTags?: () => void
	private cleanupModalMount?: () => void
	private contextLimitInput = ''
	private outputLimitInput = ''
	private contextTextComponent?: TextComponent
	private outputTextComponent?: TextComponent

	constructor(
		plugin: NutstorePlugin,
		model: AIModelConfig,
		private onSave: (model: AIModelConfig) => Promise<boolean> | boolean,
		private isNew: boolean,
		private options: ModelEditorOptions = {},
	) {
		super(plugin.app)
		plugin.ai.lifecycle.scope.ownModal(this)
		this.draft = cloneDeep(model)
		this.ensureModalities()
		this.contextLimitInput = this.draft.limit?.context
			? formatTokenCount(this.draft.limit.context)
			: ''
		this.outputLimitInput = this.draft.limit?.output
			? formatTokenCount(this.draft.limit.output)
			: ''
		if (
			this.isNew &&
			!this.draft.id.trim() &&
			this.draft.modalities.input.length === 1 &&
			this.draft.modalities.input[0] === 'text'
		) {
			this.draft.modalities.input = []
		}
	}

	onOpen() {
		const { contentEl } = this
		contentEl.empty()
		contentEl.createEl('h2', {
			text: this.isNew
				? i18n.t('settings.ai.modals.model.createTitle')
				: i18n.t('settings.ai.modals.model.editTitle'),
		})

		new Setting(contentEl)
			.setName(i18n.t('settings.ai.model.id'))
			.setDesc(i18n.t('settings.ai.model.idDesc'))
			.then((s) => addClassTokens(s.settingEl, ':uno: setting-required'))
			.addText((text) => {
				text.setValue(this.draft.id).onChange((value) => {
					this.draft.id = value
					this.draft.name = value
					this.lastMatchedModelId = undefined
				})
				text.inputEl.addEventListener('blur', () => this.applyPresetModelById())
			})

		const modalitiesSetting = new Setting(contentEl).setName(
			i18n.t('settings.ai.model.inputModalities'),
		)
		const tagContainer = modalitiesSetting.controlEl.createDiv({
			cls: ':uno: flex flex-wrap gap-2',
		})
		const updateTags = () => {
			for (const child of Array.from(tagContainer.children)) {
				const button = child as HTMLButtonElement
				const modality = button.dataset
					.modality as AIModelConfig['modalities']['input'][number]
				const selected = this.draft.modalities.input.includes(modality)
				toggleClassTokens(button, ':uno: is-active', selected)
			}
		}
		this.updateInputModalityTags = updateTags
		for (const modality of INPUT_MODALITY_OPTIONS) {
			const button = tagContainer.createEl('button', {
				text: modality,
				cls: ':uno: model-editor-modality-tag',
			})
			button.type = 'button'
			button.dataset.modality = modality
			button.addEventListener('click', () => {
				const next = this.draft.modalities.input.includes(modality)
					? this.draft.modalities.input.filter((item) => item !== modality)
					: [...this.draft.modalities.input, modality]
				this.draft.modalities.input = this.normalizeInputModalities(next)
				updateTags()
			})
		}
		updateTags()

		new Setting(contentEl)
			.setName(i18n.t('settings.ai.model.contextLimit'))
			.setDesc(i18n.t('settings.ai.model.contextLimitDesc'))
			.addText((text) => {
				this.contextTextComponent = text
				text
					.setPlaceholder('1,048,576')
					.setValue(this.contextLimitInput)
					.onChange((value) => {
						this.contextLimitInput = value
					})
			})

		new Setting(contentEl)
			.setName(i18n.t('settings.ai.model.outputLimit'))
			.setDesc(i18n.t('settings.ai.model.outputLimitDesc'))
			.addText((text) => {
				this.outputTextComponent = text
				text
					.setPlaceholder('65,536')
					.setValue(this.outputLimitInput)
					.onChange((value) => {
						this.outputLimitInput = value
					})
			})

		new Setting(contentEl)
			.addButton((button) =>
				button
					.setButtonText(i18n.t('settings.filters.save'))
					.setCta()
					.onClick(async () => {
						if (!this.draft.id.trim()) {
							new Notice(i18n.t('settings.ai.errors.emptyModelId'))
							return
						}
						const parsedContext = parseTokenCount(this.contextLimitInput)
						if (parsedContext === undefined) {
							new Notice(i18n.t('settings.ai.errors.invalidContextLimit'))
							return
						}
						const parsedOutput = parseTokenCount(this.outputLimitInput)
						if (parsedOutput === undefined) {
							new Notice(i18n.t('settings.ai.errors.invalidOutputLimit'))
							return
						}
						try {
							const toSave = cloneDeep(this.draft)
							toSave.id = toSave.id.trim()
							toSave.limit = {
								...toSave.limit,
								context: parsedContext,
								output: parsedOutput,
							}
							toSave.modalities.input = this.normalizeInputModalities(
								toSave.modalities.input,
							)
							const ok = await this.onSave(toSave)
							if (!ok) return
							this.close()
						} catch (error) {
							logger.error(error)
							new Notice(
								`${i18n.t('settings.ai.errors.saveFailed')}: ${(error as Error)?.message}`,
							)
						}
					}),
			)
			.addButton((button) =>
				button
					.setButtonText(i18n.t('settings.filters.cancel'))
					.onClick(() => this.close()),
			)
	}

	open() {
		super.open()
		this.cleanupModalMount = applyObsidianModalMountTarget(
			this,
			this.options.modalMountTarget,
		)
	}

	onClose() {
		this.cleanupModalMount?.()
		this.cleanupModalMount = undefined
		this.contentEl.empty()
		this.updateInputModalityTags = undefined
		this.contextTextComponent = undefined
		this.outputTextComponent = undefined
	}

	private ensureModalities() {
		this.draft.modalities = this.draft.modalities || { input: [], output: [] }
		this.draft.modalities.input = this.normalizeInputModalities(
			this.draft.modalities.input,
		)
		this.draft.modalities.output = this.draft.modalities.output || []
	}

	private normalizeInputModalities(
		modalities: AIModelConfig['modalities']['input'],
	): AIModelConfig['modalities']['input'] {
		const unique = new Set(modalities)
		return INPUT_MODALITY_OPTIONS.filter((modality) => unique.has(modality))
	}

	private applyPresetModelById() {
		if (!this.options.findPresetOnSave) return
		const trimmedId = this.draft.id.trim()
		if (!trimmedId || this.lastMatchedModelId === trimmedId) return
		this.lastMatchedModelId = trimmedId
		const presetModel = resolvePresetModel(
			trimmedId,
			this.options.presetProviderApi,
		)
		if (!presetModel) return
		this.draft = {
			...cloneDeep(presetModel),
			id: trimmedId,
			modalities: {
				...cloneDeep(presetModel.modalities),
				input: this.normalizeInputModalities(presetModel.modalities.input),
			},
		}
		if (presetModel.limit) {
			this.contextLimitInput = formatTokenCount(presetModel.limit.context)
			this.outputLimitInput = formatTokenCount(presetModel.limit.output)
			this.contextTextComponent?.setValue(this.contextLimitInput)
			this.outputTextComponent?.setValue(this.outputLimitInput)
		}
		this.updateInputModalityTags?.()
	}
}

// Shared by every provider setup surface so duplicate-ID handling stays in one place.
export function openProviderSetupModelEditor(
	plugin: NutstorePlugin,
	model: AIModelConfig,
	save: (model: AIModelConfig) => boolean,
	modalMountTarget?: ChatModalMountTarget,
) {
	new ModelEditorModal(
		plugin,
		model,
		(saved) => {
			const ok = save(saved)
			if (!ok) new Notice(i18n.t('settings.ai.errors.duplicateModelId'))
			return ok
		},
		false,
		{ modalMountTarget },
	).open()
}
