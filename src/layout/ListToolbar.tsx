import React from 'react';
import { Button } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import './ListToolbar.css';

interface ListToolbarProps {
  children: React.ReactNode;
  addLabel: string;
  onAdd: () => void;
}

export default function ListToolbar({ children, addLabel, onAdd }: ListToolbarProps) {
  return (
    <div className="list-toolbar">
      {children}
      <Button type="primary" icon={<PlusOutlined />} onClick={onAdd}>{addLabel}</Button>
    </div>
  );
}
