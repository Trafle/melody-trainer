"""The two DynamoDB calls the progress API uses, kept in memory. Import it before lambda_function."""
import os
import sys
import types


class ConditionalCheckFailedException(Exception):
    pass


class FakeDynamo:
    exceptions = types.SimpleNamespace(ConditionalCheckFailedException=ConditionalCheckFailedException)

    def __init__(self):
        self.rows, self.writes, self.before_put = {}, 0, None

    def get_item(self, TableName, Key, ConsistentRead=False):
        row = self.rows.get(Key["sub"]["S"])
        return {"Item": dict(row)} if row else {}

    def put_item(self, TableName, Item, ConditionExpression=None, ExpressionAttributeNames=None, ExpressionAttributeValues=None):
        if self.before_put:
            hook, self.before_put = self.before_put, None
            hook()
        row, names = self.rows.get(Item["sub"]["S"]) or {}, ExpressionAttributeNames or {}
        if ConditionExpression:
            if ConditionExpression.startswith("attribute_not_exists("):
                passed = names[ConditionExpression[21:-1]] not in row
            else:
                name, value = ConditionExpression.split(" = ")
                passed = row.get(names[name]) == ExpressionAttributeValues[value]
            if not passed:
                raise ConditionalCheckFailedException()
        assert sum(len(v.get("S", v.get("B", v.get("N", "")))) for v in Item.values()) < 400_000, "over DynamoDB's limit"
        self.rows[Item["sub"]["S"]] = dict(Item)
        self.writes += 1


db = FakeDynamo()
sys.modules["boto3"] = types.SimpleNamespace(client=lambda name: db)
os.environ.setdefault("TABLE", "test")
os.environ.setdefault("GOOGLE_CLIENT_ID", "test-client")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend"))
