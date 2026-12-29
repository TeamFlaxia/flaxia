// Lightweight OpenUI manifest names for plugin metadata. Pure strings: no
// lang-core/zod import so UI and plugin bundles stay lazy.

export const THEIA_OPENUI_LIBRARY_ID = 'flaxia-openui-1';
export const THEIA_OPENUI_ROOT = 'Card';

export const THEIA_OPENUI_COMPONENTS: readonly string[] = Object.freeze([
  'Card',
  'Col',
  'Row',
  'Title',
  'Text',
  'Caption',
  'Badge',
  'List',
  'Table',
  'Button',
  'Input',
  'TextArea',
  'Checkbox',
  'Select',
  'Divider',
  'Link',
  'HtmlView',
]);

export const THEIA_OPENUI_FUNCTIONS: readonly string[] = Object.freeze(['Clamp', 'Percent', 'Default']);

export const THEIA_OPENUI_ACTIONS: readonly string[] = Object.freeze(['CopyToClipboard']);
