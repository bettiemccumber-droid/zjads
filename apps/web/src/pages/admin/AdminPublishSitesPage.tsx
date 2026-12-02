import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, Modal, Popconfirm, Space, Table, Typography, message } from 'antd';
import { api, type ApiResult } from '../../api/client';

interface Site {
  id: number;
  name: string;
  domain: string;
  publishUrl: string;
  hasToken: boolean;
}

/**
 * 管理员维护内容站。员工在自己的投放页里绑定这些站点。
 */
export default function AdminPublishSitesPage() {
  const [sites, setSites] = useState<Site[]>([]);
  const [editing, setEditing] = useState<Site | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();

  const load = useCallback(async () => {
    const res = await api.get<ApiResult<Site[]>>('/publish-sites');
    if (res.data.success) setSites(res.data.data);
  }, []);

  useEffect(() => {
    void load().catch(() => message.error('加载内容站失败'));
  }, [load]);

  /**
   * 打开编辑弹窗，带上名称、域名和发布接口。
   */
  const openEdit = (row: Site) => {
    setEditing(row);
    editForm.setFieldsValue({
      name: row.name,
      domain: row.domain,
      publishUrl: row.publishUrl,
      token: '',
    });
  };

  /**
   * 保存名称、域名、发布地址；密钥留空则不改。
   */
  const saveEdit = async () => {
    if (!editing) return;
    const values = await editForm.validateFields() as {
      name: string;
      domain: string;
      publishUrl?: string;
      token?: string;
    };
    setSaving(true);
    try {
      const res = await api.patch<ApiResult<Site>>(`/publish-sites/${editing.id}`, values);
      if (!res.data.success) {
        message.error(res.data.message || '保存失败');
        return;
      }
      message.success('内容站已更新');
      setEditing(null);
      await load();
    } catch (error) {
      const text =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      message.error(text || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  /**
   * 删除内容站；仍有文章时后端会拒绝。
   */
  const removeSite = async (row: Site) => {
    try {
      const res = await api.delete<ApiResult<{ id: number; unboundAccounts: number }>>(`/publish-sites/${row.id}`);
      if (!res.data.success) {
        message.error(res.data.message || '删除失败');
        return;
      }
      const unbound = res.data.data?.unboundAccounts ?? 0;
      message.success(unbound > 0 ? `已删除，并清空了 ${unbound} 个联盟账号的站点绑定` : '内容站已删除');
      await load();
    } catch (error) {
      const text =
        typeof error === 'object' && error && 'response' in error
          ? (error as { response?: { data?: { message?: string } } }).response?.data?.message
          : undefined;
      message.error(text || '删除失败');
    }
  };

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Typography.Title level={4} style={{ margin: 0 }}>内容站</Typography.Title>
      <Alert
        type="info"
        showIcon
        message="这里添加、修改、删除内容站。员工登录后，在自己的投放页里把联盟账号绑到这些站点上。"
      />
      <Card size="small">
        <Form
          form={form}
          layout="inline"
          onFinish={async (values: { name: string; domain: string; publishUrl?: string; token?: string }) => {
            const res = await api.post<ApiResult<Site>>('/publish-sites', values);
            if (!res.data.success) return message.error(res.data.message || '添加失败');
            message.success('内容站已添加');
            form.resetFields();
            await load();
          }}
        >
          <Form.Item name="name" rules={[{ required: true, message: '填写名称' }]}>
            <Input placeholder="Blivio" />
          </Form.Item>
          <Form.Item name="domain" rules={[{ required: true, message: '填写域名' }]}>
            <Input placeholder="www.example.top" />
          </Form.Item>
          <Form.Item name="publishUrl">
            <Input placeholder="https://www.example.top/api/posts" style={{ width: 280 }} />
          </Form.Item>
          <Form.Item name="token">
            <Input.Password placeholder="发布密钥" style={{ width: 180 }} />
          </Form.Item>
          <Button type="primary" htmlType="submit">添加</Button>
        </Form>
        <Table
          style={{ marginTop: 12 }}
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={sites}
          columns={[
            { title: '名称', dataIndex: 'name' },
            { title: '域名', dataIndex: 'domain' },
            { title: '发布地址', dataIndex: 'publishUrl', ellipsis: true, render: (value: string) => value || '—' },
            { title: '密钥', dataIndex: 'hasToken', width: 90, render: (value: boolean) => (value ? '已设置' : '未设置') },
            {
              title: '操作',
              width: 140,
              render: (_: unknown, row: Site) => (
                <Space size={0}>
                  <Button type="link" onClick={() => openEdit(row)}>
                    编辑
                  </Button>
                  <Popconfirm
                    title={`删除内容站「${row.name}」？`}
                    description="已绑定的联盟账号会取消站点绑定；若还有文章则无法删除。"
                    okText="删除"
                    okButtonProps={{ danger: true }}
                    cancelText="取消"
                    onConfirm={() => void removeSite(row)}
                  >
                    <Button type="link" danger>
                      删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <Modal
        title={editing ? `编辑内容站：${editing.name}` : '编辑内容站'}
        open={editing != null}
        onCancel={() => setEditing(null)}
        onOk={() => void saveEdit()}
        confirmLoading={saving}
        okText="保存"
        destroyOnClose
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '填写名称' }]}>
            <Input placeholder="echoesofmind" />
          </Form.Item>
          <Form.Item
            name="domain"
            label="域名"
            rules={[{ required: true, message: '填写域名' }]}
            extra="填实际访问域名，例如 www.echoesofmind.top（不要填错成 .com）。"
          >
            <Input placeholder="www.echoesofmind.top" />
          </Form.Item>
          <Form.Item name="publishUrl" label="发布地址" extra="文章会 POST 到这个地址。留空则只在本地保存。">
            <Input placeholder="https://www.echoesofmind.top/api/posts" />
          </Form.Item>
          <Form.Item name="token" label="发布密钥" extra="留空表示不改原来的密钥。请求头是 Authorization: Bearer。">
            <Input.Password placeholder="已设置的密钥不会回显" />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
