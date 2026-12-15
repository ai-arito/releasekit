import { cloneElement, useId, useState, type InputHTMLAttributes, type TextareaHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { Field as AstryxField } from '@astryxdesign/core/Field';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
export { Switch } from '@astryxdesign/core/Switch';

export function Field({ label, hint, error, optional, children }: { label: string; hint?: string; error?: string; optional?: boolean; children: ReactElement<{ id?: string; 'aria-describedby'?: string }> }) {
  const generated = useId();
  const id = children.props.id ?? generated;
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  const describedBy = [children.props['aria-describedby'], hint && descriptionId, error && errorId].filter(Boolean).join(' ') || undefined;
  return <AstryxField label={label} inputID={id} description={hint} descriptionID={descriptionId} isOptional={optional} status={error ? { type: 'error', message: error, messageID: errorId } : undefined}>
    {cloneElement(children, { id, 'aria-describedby': describedBy })}
  </AstryxField>;
}

/** Preserve native form events/constraints while Astryx owns the entire control surface. */
export function Input({ value, defaultValue, onChange, disabled, required, readOnly, autoFocus, name, className, style, type = 'text', ref, size: _size, autoCapitalize: _caps, ...props }: InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) {
  const [local, setLocal] = useState(String(defaultValue ?? ''));
  return <TextInput {...props} {...{ required }} ref={ref} type={type as 'text' | 'email' | 'password' | 'search' | 'tel' | 'url'} label={props['aria-label'] ?? ''} isLabelHidden value={String(value ?? local)} onChange={(next, event) => { setLocal(next); onChange?.(event); }} isDisabled={disabled} isRequired={required} isReadOnly={readOnly} hasAutoFocus={autoFocus} htmlName={name} containerClassName={className} containerStyle={style} controlStyle={{ minHeight: 'var(--ctl-h)' }} />;
}
export function Textarea({ value, defaultValue, onChange, disabled, required, readOnly, autoFocus, name, className, style, ref, autoCapitalize: _caps, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: React.Ref<HTMLTextAreaElement> }) {
  const [local, setLocal] = useState(String(defaultValue ?? ''));
  return <TextArea {...props} {...{ required }} ref={ref} label={props['aria-label'] ?? ''} isLabelHidden value={String(value ?? local)} onChange={(next, event) => { setLocal(next); onChange?.(event); }} isDisabled={disabled} isRequired={required} isReadOnly={readOnly} hasAutoFocus={autoFocus} htmlName={name} containerClassName={className} containerStyle={style} />;
}
export function Checkbox({ label, children, checked, disabled, onChange, className, title, size: _size, autoCapitalize: _caps, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'children'> & { label?: string; children?: ReactNode }) {
  const generated = useId();
  const id = props.id ?? generated;
  return <span className={`check${className ? ` ${className}` : ""}`} title={title}><CheckboxInput {...props} id={id} label={label ?? ''} isLabelHidden={Boolean(children)} aria-labelledby={props['aria-labelledby'] ?? (children && !props['aria-label'] ? `${id}-label` : undefined)} value={checked ?? false} isDisabled={disabled} onChange={(_, event) => onChange?.(event)} />{children && <label id={`${id}-label`} htmlFor={id}>{children}</label>}</span>;
}
