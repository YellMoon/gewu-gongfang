import React from 'react';
import { InputNumber } from 'antd';
import type { InputNumberProps } from 'antd';

type EditorAmountInputProps = Omit<InputNumberProps<number>, 'suffix'> & {
  unit: string;
  unitAction?: { label: string; onClick: () => void };
};

const EditorAmountInput = React.forwardRef<React.ComponentRef<typeof InputNumber>, EditorAmountInputProps>(
  function EditorAmountInput({ unit, unitAction, className, style, controls = false, ...props }, ref) {
    const text = String(props.value ?? '');
    const width = Math.max(1, text.length + (text.includes('.') ? 0.1 : 0.6));

    return (
      <InputNumber
        {...props}
        ref={ref}
        className={className ? `editor-modal__amount ${className}` : 'editor-modal__amount'}
        style={{ ...style, '--editor-amount-width': `${width}ch` } as React.CSSProperties}
        controls={controls}
        suffix={unitAction ? (
          <button
            type="button"
            className="editor-modal__amount-unit editor-modal__amount-unit-button"
            aria-label={unitAction.label}
            title={unitAction.label}
            onClick={unitAction.onClick}
          >
            {unit}
          </button>
        ) : <span className="editor-modal__amount-unit" aria-hidden="true">{unit}</span>}
      />
    );
  },
);

export default EditorAmountInput;
