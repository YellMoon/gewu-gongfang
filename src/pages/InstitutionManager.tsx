import React, { useState, useEffect } from 'react';
import { 
  Button, Form, Input, InputNumber,
  Space, message, Popconfirm, Statistic
} from 'antd';
import Table from '../components/NumberedTable';
import { PlusOutlined, EditOutlined, DeleteOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { Institution } from '../types';
import DataPageLayout from '../layout/DataPageLayout';

const InstitutionManager: React.FC = () => {
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [courses, setCourses] = useState<any[]>([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingInst, setEditingInst] = useState<Institution | null>(null);
  const [form] = Form.useForm();
  const dbService = (window as any).dbService;

  const loadInstitutions = async () => {
    if (!dbService) {
      console.warn('dbService not available yet');
      return;
    }
    const data = dbService.getAllInstitutions();
    const studentsData = dbService.getAllStudents();
    const coursesData = dbService.getAllCourses();
    setInstitutions(data);
    setStudents(studentsData);
    setCourses(coursesData);
  };

  useEffect(() => {
    loadInstitutions();
    // UTF-8: refresh acknowledged data without discarding the original editor.
    window.addEventListener('authority-projection-refreshed', loadInstitutions);
    return () => window.removeEventListener('authority-projection-refreshed', loadInstitutions);
  }, []);

  const handleAdd = () => {
    setEditingInst(null);
    form.resetFields();
    setModalVisible(true);
  };

  const handleEdit = (inst: Institution) => {
    setEditingInst(inst);
    form.setFieldsValue(inst);
    setModalVisible(true);
  };

  const handleDelete = async (id: string) => {
    dbService.deleteInstitution(id);
    message.success('删除成功');
    loadInstitutions();
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      if (editingInst) {
        dbService.updateInstitution(editingInst.id, values);
        message.success('更新成功');
      } else {
        dbService.createInstitution(values);
        message.success('添加成功');
      }
      setModalVisible(false);
      loadInstitutions();
    } catch (error: any) {
      console.error('验证失败:', error);
    }
  };

  const columns: ColumnsType<Institution> = [
    { title: '机构名称', dataIndex: 'name', key: 'name', width: 200 },
    { title: '联系人', dataIndex: 'contact_person', key: 'contact_person', width: 100 },
    { title: '联系电话', dataIndex: 'contact_phone', key: 'contact_phone', width: 130 },
    { 
      title: '分成比例', 
      dataIndex: 'revenue_share', 
      key: 'revenue_share',
      width: 100,
      render: (share?: number) => share ? `${share}%` : '-'
    },
    {
      title: '操作',
      key: 'action',
      width: 150,
      render: (_, record) => (
        <Space size="small">
          <Button type="link" icon={<EditOutlined />} onClick={() => handleEdit(record)}>编辑</Button>
          <Popconfirm title="确定删除吗？" onConfirm={() => handleDelete(record.id)}>
            <Button type="link" danger icon={<DeleteOutlined />}>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <DataPageLayout
      toolbar={(
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
          <Space size={18} wrap>
            <Statistic 
              title="机构总数" 
              value={institutions.length} 
            />
            <Statistic 
              title="机构关联学生数" 
              value={students.filter((s: any) => s.institution_id).length} 
            />
            <Statistic 
              title="机构关联课程数" 
              value={courses.filter((c: any) => c.institution_id).length} 
            />
          </Space>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>添加机构</Button>
        </div>
      )}
      table={(
        <Table 
          columns={columns} 
          dataSource={institutions} 
          rowKey="id"
          pagination={{ pageSize: 20 }}
        />
      )}
      modalOpen={modalVisible}
      modalTitle={editingInst ? '编辑机构' : '添加机构'}
      modalWidth={520}
      editorModal
      onModalCancel={() => setModalVisible(false)}
      modalFooter={(
        <>
          <Button onClick={() => setModalVisible(false)}>取消</Button>
          <Button type="primary" onClick={handleSubmit}>保存</Button>
        </>
      )}
      modalContent={(
        <Form form={form} layout="vertical" className="editor-form editor-form--compact">
          <section className="editor-form__details" aria-label="机构资料">
            <div className="editor-form__fields">
              <div>
                <Form.Item name="name" label="机构名称" rules={[{ required: true, message: '请输入机构名称' }]}>
                  <Input placeholder="输入机构名称" />
                </Form.Item>
                <Form.Item name="contact_person" label="联系人">
                  <Input placeholder="输入姓名" />
                </Form.Item>
              </div>
              <div>
                <Form.Item name="contact_phone" label="联系电话">
                  <Input inputMode="tel" placeholder="输入电话" />
                </Form.Item>
                <Form.Item name="revenue_share" label="分成比例" initialValue={30}>
                  <InputNumber min={0} max={100} suffix="%" />
                </Form.Item>
              </div>
            </div>
            <Form.Item name="notes" label="详情" className="editor-form__details-row">
              <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} placeholder="输入详情" />
            </Form.Item>
          </section>
        </Form>
      )}
    />
  );
};

export default InstitutionManager;
