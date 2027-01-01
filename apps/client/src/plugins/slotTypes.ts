import type React from 'react';
import type { Extension } from '@codemirror/state';
import type { InwardNode, NodeViewConfig, PropertyDef, PropertyValue } from '@inward/core';

/**
 * Contribution rendered inside an outline block slot (`block.leading`,
 * `block.trailing`, `block.below`). Implementations must preserve 0px vertical
 * jump between preview and live-edit states.
 */
export interface BlockWidgetContribution {
  id: string;
  /** Optional sort weight; lower values render first. */
  order?: number;
  /** Optional predicate controlling whether the widget renders for a node. */
  when?: (node: InwardNode) => boolean;
  render: (props: {
    node: InwardNode;
    isEditing: boolean;
    isMobile: boolean;
  }) => React.ReactNode;
}

/**
 * Contribution that injects CodeMirror 6 extensions into `LiveBlockEditor`
 * (`editor.extensions`).
 */
export interface EditorExtensionContribution {
  id: string;
  order?: number;
  /** Return one or more CM6 extensions for the active editing session. */
  create: (ctx: {
    nodeId: string;
    isMobile: boolean;
  }) => Extension | Extension[];
}

/**
 * Contribution that registers a custom view renderer (`view.renderer`)
 * alongside built-in table/list/kanban views.
 */
export interface ViewRendererContribution {
  id: string;
  /** View layout key (e.g. 'table', 'board', 'calendar'). */
  layout: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  render: (props: {
    viewNode: InwardNode;
    config: NodeViewConfig;
    rows: InwardNode[];
  }) => React.ReactNode;
}

/**
 * Contribution that renders or edits a custom `PropertyDef` type (`property.renderer`).
 */
export interface PropertyRendererContribution {
  id: string;
  /** Target property type or `pluginId:type` key. */
  propertyType: string;
  renderCell: (props: {
    node: InwardNode;
    propertyDef: PropertyDef;
    value: PropertyValue;
    onChange: (nextValue: PropertyValue) => void;
    readOnly?: boolean;
  }) => React.ReactNode;
}

/**
 * Contribution that adds an item to the top-right `•••` settings menu (`menu.settings`).
 */
export interface MenuContribution {
  id: string;
  label: string;
  group?: 'view' | 'data' | 'sync' | 'system';
  order?: number;
  icon?: React.ComponentType<{ className?: string }>;
  when?: () => boolean;
  checked?: () => boolean;
  onSelect: () => void | Promise<void>;
}

/**
 * Contribution that adds a panel to the right reference sidebar (`sidebar.panel`).
 */
export interface SidebarPanelContribution {
  id: string;
  title: string;
  order?: number;
  icon?: React.ComponentType<{ className?: string }>;
  when?: () => boolean;
  render: (props: {
    activePageId: string | null;
    zoomedBlockId: string | null;
  }) => React.ReactNode;
}

/**
 * Client-side extension slot map.
 */
export interface ClientExtensionSlots {
  'block.leading': BlockWidgetContribution;
  'block.trailing': BlockWidgetContribution;
  'block.below': BlockWidgetContribution;
  'editor.extensions': EditorExtensionContribution;
  'view.renderer': ViewRendererContribution;
  'property.renderer': PropertyRendererContribution;
  'menu.settings': MenuContribution;
  'sidebar.panel': SidebarPanelContribution;
}

declare module '@inward/kernel' {
  interface ExtensionSlots {
    'block.leading': BlockWidgetContribution;
    'block.trailing': BlockWidgetContribution;
    'block.below': BlockWidgetContribution;
    'editor.extensions': EditorExtensionContribution;
    'view.renderer': ViewRendererContribution;
    'property.renderer': PropertyRendererContribution;
    'menu.settings': MenuContribution;
    'sidebar.panel': SidebarPanelContribution;
  }
}
